import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp, type BuildAppOptions } from '../src/app.js';

export const TEST_ADMIN_PASSWORD = 'test-admin-password';
export const TEST_DEVICE_TOKEN = 'test-device-token';

export async function createTestApp(overrides: Partial<BuildAppOptions> = {}): Promise<{
  app: FastifyInstance & { ctx: Awaited<ReturnType<typeof buildApp>>['ctx'] };
  tempDir: string;
  cleanup: () => Promise<void>;
  loginAdmin: () => Promise<string>;
}> {
  const tempDir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'videowand-server-test-'));
  let app: Awaited<ReturnType<typeof buildApp>>;
  try {
    app = await buildApp({
      dataDir: tempDir,
      dbPath: ':memory:',
      adminPassword: TEST_ADMIN_PASSWORD,
      deviceToken: TEST_DEVICE_TOKEN,
      logger: false,
      ...overrides,
    });
  } catch (error) {
    rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
  return {
    app,
    tempDir,
    cleanup: async () => {
      await app.close();
      rmSync(tempDir, { recursive: true, force: true });
    },
    loginAdmin: async () => {
      const response = await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password: TEST_ADMIN_PASSWORD } });
      if (response.statusCode !== 200) throw new Error(`Login failed: ${response.body}`);
      return response.headers['set-cookie']!.toString().split(';')[0];
    },
  };
}
