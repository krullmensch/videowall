import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../src/api/client';
import { PDF_ERROR_MESSAGE, isPdfFile, useUploadQueue } from '../src/hooks/useUploadQueue';

vi.mock('../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/api/client')>()),
  uploadAssetWithTus: vi.fn(),
}));

const file = new File(['x'], 'a.png', { type: 'image/png' });
const ok = () => ({ promise: Promise.resolve('asset-1'), abort: vi.fn() });
const pending = () => ({ promise: new Promise<string>(() => {}), abort: vi.fn() });

function setup() {
  return renderHook(() => useUploadQueue({ ensureBeitrag: async () => 'b-1', onReloadAssets: async () => [] }));
}

describe('useUploadQueue retryUpload', () => {
  // Block body: a returned mock would be run by vitest as the teardown.
  beforeEach(() => {
    vi.mocked(api.uploadAssetWithTus).mockReset();
  });

  it('lädt nach einem Fehler dieselbe Datei unter derselben ID erneut hoch', async () => {
    vi.mocked(api.uploadAssetWithTus)
      .mockImplementationOnce(() => ({ promise: Promise.reject(new Error('Netz weg')), abort: vi.fn() }))
      .mockImplementationOnce(ok);
    const onAssetUploaded = vi.fn();
    const { result } = setup();
    await act(() => result.current.enqueueFiles([file], { onAssetUploaded }));
    const id = result.current.items[0]!.id;
    expect(result.current.items[0]).toMatchObject({ status: 'error', error: 'Netz weg' });

    act(() => result.current.retryUpload(id));
    await waitFor(() => expect(result.current.items[0]!.status).toBe('done'));
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0]!.error).toBeUndefined();
    expect(onAssetUploaded).toHaveBeenCalledWith('asset-1', expect.objectContaining({ id }));
    expect(vi.mocked(api.uploadAssetWithTus).mock.calls[1]![0].file).toBe(file);

    act(() => result.current.retryUpload(id));
    expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(2);
  });

  it('kann einen wiederholten Upload abbrechen, startet aktive nicht doppelt und vergisst geschlossene', async () => {
    const abort = vi.fn();
    vi.mocked(api.uploadAssetWithTus)
      .mockImplementationOnce(pending)
      .mockImplementationOnce(() => ({ promise: new Promise<string>(() => {}), abort }));
    const { result } = setup();
    act(() => void result.current.enqueueFiles([file]));
    await waitFor(() => expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(1));
    const id = result.current.items[0]!.id;
    act(() => result.current.cancelUpload(id));
    await waitFor(() => expect(result.current.items[0]!.status).toBe('aborted'));

    act(() => {
      result.current.retryUpload(id);
      result.current.retryUpload(id);
    });
    await waitFor(() => expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(2));
    act(() => result.current.cancelUpload(id));
    await waitFor(() => expect(result.current.items[0]!.status).toBe('aborted'));
    expect(abort).toHaveBeenCalled();

    act(() => result.current.dismissUpload(id));
    act(() => result.current.retryUpload(id));
    expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(2);
  });

  it('wiederholt nach gescheitertem Neuladen nur das Neuladen, nicht den Upload', async () => {
    vi.mocked(api.uploadAssetWithTus).mockImplementation(ok);
    // Auch ein sonst endgültiger Status sperrt das nicht: die Datei liegt schon auf dem Server.
    const onReloadAssets = vi.fn().mockRejectedValueOnce(new api.ApiError(409, 'Konflikt')).mockResolvedValue([]);
    const onAssetUploaded = vi.fn();
    const { result } = renderHook(() => useUploadQueue({ ensureBeitrag: async () => 'b-1', onReloadAssets }));
    await act(() => result.current.enqueueFiles([file], { onAssetUploaded }));
    const id = result.current.items[0]!.id;
    expect(result.current.items[0]).toMatchObject({ status: 'error', retryable: true });
    expect(onAssetUploaded).not.toHaveBeenCalled();

    act(() => result.current.retryUpload(id));
    await waitFor(() => expect(result.current.items[0]!.status).toBe('done'));
    expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(1);
    expect(onReloadAssets).toHaveBeenCalledTimes(2);
    expect(onAssetUploaded).toHaveBeenCalledWith('asset-1', expect.objectContaining({ id }));
  });

  it.each([409, 413, 422])('bietet nach endgültigem %i keinen Retry an', async (status) => {
    vi.mocked(api.uploadAssetWithTus).mockImplementation(() => ({
      promise: Promise.reject(new api.ApiError(status, 'abgelehnt')),
      abort: vi.fn(),
    }));
    const { result } = setup();
    await act(() => result.current.enqueueFiles([file]));
    expect(result.current.items[0]).toMatchObject({ status: 'error', retryable: false });

    act(() => result.current.retryUpload(result.current.items[0]!.id));
    expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(1);
  });
});

describe('useUploadQueue PDF-Vorabprüfung', () => {
  beforeEach(() => {
    vi.mocked(api.uploadAssetWithTus).mockReset();
  });

  it('empfiehlt den Export als PNG oder MP4, ohne ein Werkzeug zu nennen', () => {
    expect(PDF_ERROR_MESSAGE).not.toMatch(/canva/i);
    expect(PDF_ERROR_MESSAGE).toMatch(/Als PNG \(Bild\) oder MP4 \(Video\) exportieren/);
  });

  it('erkennt PDFs an Endung oder MIME-Typ', () => {
    expect(isPdfFile({ name: 'Plakat.PDF', type: '' })).toBe(true);
    expect(isPdfFile({ name: 'plakat', type: 'application/pdf' })).toBe(true);
    expect(isPdfFile({ name: 'pdf.png', type: 'image/png' })).toBe(false);
  });

  it('lehnt PDFs sofort ohne Upload und Retry ab, andere Dateien laufen weiter', async () => {
    vi.mocked(api.uploadAssetWithTus).mockImplementation(ok);
    const onNotifyError = vi.fn();
    const { result } = renderHook(() =>
      useUploadQueue({ ensureBeitrag: async () => 'b-1', onReloadAssets: async () => [], onNotifyError }),
    );
    const pdf = new File(['x'], 'plakat.pdf', { type: 'application/pdf' });
    await act(() => result.current.enqueueFiles([pdf, file]));

    expect(result.current.items[0]).toMatchObject({ status: 'error', retryable: false, error: PDF_ERROR_MESSAGE });
    expect(result.current.items[1]).toMatchObject({ status: 'done' });
    expect(onNotifyError).toHaveBeenCalledWith(`„plakat.pdf“: ${PDF_ERROR_MESSAGE}`);
    expect(api.uploadAssetWithTus).toHaveBeenCalledTimes(1);
  });
});
