# Package 3: Static Design Templates & Header Popup with Agent Prompt — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.  
> **Recommended subagent model:** Claude Sonnet (`claude-sonnet-5-6`) — completely independent of Packages 1, 2, and 4; ideal for Wave 1 parallel execution.

**Goal:** Generate static pixel-accurate videowall templates (PNG, SVG, PSD for fixed `bezelPx = 99`) once locally into `apps/web/public/templates/`, provide a single editable standard prompt file for AI agents, and expose both via a clean **„Vorlagen“** popup modal triggered from the upload header (Desktop + Mobile).

**Architecture:** A standalone Node script (`scripts/generate-templates.mjs`, zero external npm dependencies using `node:zlib` for PNG/PSD generation and plain template strings for SVG) writes the static template assets into `apps/web/public/templates/`. `apps/web/src/config/templates.ts` and `apps/web/src/config/agentPrompt.ts` centralize the downloadable file list and prompt text. `TemplatesModal.tsx` renders the popup dialog, mounted from `UploadPage.tsx` (Desktop header) and `MobileTopBar.tsx` / `MobileStudio.tsx` (Mobile header + menu).

**Tech Stack:** Node.js (`node:zlib` built-in), React 19, TypeScript, Tailwind CSS v4, `@base-ui/react` / existing modal patterns, `iconoir-react`, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-26-videowall-improvements-design.md` (§5 Package 3)

## Global Constraints

- Fixed wall geometry (`bezelPx = 99` permanently):
  - Full canvas: `3438 × 1920 px`.
  - Monitor 1: `x = 0..1079`, Bezel 1: `x = 1080..1178` (`99 px`), Monitor 2: `x = 1179..2258`, Bezel 2: `x = 2259..2357` (`99 px`), Monitor 3: `x = 2358..3437`.
  - Single monitor: `1080 × 1920 px`.
- Zero new runtime dependencies in `apps/web/package.json`.
- No mention of `"Canva"` anywhere in the modal, templates, or prompt.
- Standard agent prompt lives in one easy-to-edit file (`apps/web/src/config/agentPrompt.ts`) so the user can swap the draft text 1:1 later.

## Review Focus

- Generated `videowand-3438x1920-overlay.png` must have valid PNG signature (`89 50 4E 47 0D 0A 1A 0A`), IHDR width `3438`, height `1920`, RGBA color type `6`, and non-zero transparent interior pixels (so overlaying it in DaVinci/Premiere/Photoshop does not hide user artwork).
- Generated `videowand-3438x1920-vorlage.psd` must have valid `8BPS` signature, version `1`, width `3438`, height `1920`, 8-bit RGB, at least 2 named layers, and Photoshop Guide Resource Block `0x0408` with vertical guides at `1080, 1179, 2259, 2358` (encoded as `x * 32`).
- Generated `videowand-3438x1920-vorlage.svg` must have `viewBox="0 0 3438 1920"` and named `<g id="...">` groups for `Monitor_1`, `Monitor_2`, `Monitor_3`, and `Stege_99px`.
- Clipboard copy button must gracefully fall back (or show error feedback) if `navigator.clipboard.writeText` is unavailable/denied in non-HTTPS local dev contexts.
- Modal must close cleanly via Escape key, backdrop click, and close button without losing unsaved upload draft state on Desktop or Mobile.

---

### Task 1: Static Template Generator Script & Committed Template Assets

**Files:**
- Create: `scripts/generate-templates.mjs`
- Create (generated): `apps/web/public/templates/videowand-3438x1920-overlay.png`
- Create (generated): `apps/web/public/templates/videowand-einzelmonitor-1080x1920.png`
- Create (generated): `apps/web/public/templates/videowand-3438x1920-vorlage.svg`
- Create (generated): `apps/web/public/templates/videowand-3438x1920-vorlage.psd`
- Test: `apps/web/test/TemplatesAssets.test.ts` (Create)

**Interfaces:**
- Consumes: Fixed wall dimensions (`3438 × 1920`, `1080 × 1920`, bezels at `1080..1178` & `2259..2357`).
- Produces: Valid static PNG, SVG, and layered PSD files with embedded guides under `apps/web/public/templates/`.

- [ ] **Step 1: Write failing asset verification test in `apps/web/test/TemplatesAssets.test.ts`**

Write tests reading the 4 files from `apps/web/public/templates/` and asserting:
1. `videowand-3438x1920-overlay.png`: PNG magic bytes, IHDR width `3438`, height `1920`, colorType `6` (RGBA), size > 5 KB and < 500 KB.
2. `videowand-einzelmonitor-1080x1920.png`: PNG magic bytes, IHDR width `1080`, height `1920`, colorType `6`.
3. `videowand-3438x1920-vorlage.svg`: contains `viewBox="0 0 3438 1920"`, `id="Monitor_1"`, `id="Monitor_2"`, `id="Monitor_3"`, `id="Stege_99px"`, `width="99"`, does NOT match `/canva/i`.
4. `videowand-3438x1920-vorlage.psd`: starts with `8BPS`, version `1`, height `1920`, width `3438`, depth `8`, colorMode `3` (RGB), contains `8BIM` image resource block `0x0408` (Photoshop Grid & Guides) with 4 vertical guides at `1080*32`, `1179*32`, `2259*32`, `2358*32`, and layer names `Stege_99px` & `Monitor_Rahmen`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/web test -- test/TemplatesAssets.test.ts --reporter=dot`  
Expected: FAIL (files do not exist yet).

- [ ] **Step 3: Implement `scripts/generate-templates.mjs` and run it**

Implement zero-dependency Node script using `node:zlib` (`deflateSync`):
- PNG encoder writing IHDR + IDAT (filter type 0 scanlines) + IEND with valid CRC32:
  - `videowand-3438x1920-overlay.png`: transparent canvas, crisp 4 px white/cyan monitor borders, 5 % title-safe dashed margins, translucent red diagonal-hatched bezel bands at `x = 1080..1178` and `2259..2357`.
  - `videowand-einzelmonitor-1080x1920.png`: transparent `1080 × 1920` canvas with crisp outer border and 5 % title-safe margin.
- SVG writer for `videowand-3438x1920-vorlage.svg`: clean Illustrator/Affinity-compatible SVG with named `<g>` layers (`Monitor_1`, `Monitor_2`, `Monitor_3`, `Stege_99px`, `Safe_Zones`) and crisp text annotations (`Monitor 1 (1080×1920)`, `Steg 99 px`, etc.).
- PSD writer for `videowand-3438x1920-vorlage.psd`: valid PSD v1 file (RGB 8-bit, 4 channels RGBA or 3 channels + PackBits RLE compressed channel data so file size stays compact ~100–400 KB) with:
  - Image Resource Block `0x0408` containing 4 vertical guides (`1080`, `1179`, `2259`, `2358`),
  - Layer 1: `Hintergrund` (dark neutral `#09090B` canvas),
  - Layer 2: `Monitor_Rahmen` (transparent overlay with monitor & safe-zone outlines),
  - Layer 3: `Stege_99px` (translucent red bezel warning strips at `x = 1080..1178` and `2259..2357`),
  - Merged composite image data (PackBits RLE) so previews in DaVinci Resolve, After Effects, macOS Finder, and Windows Explorer render cleanly.

Run: `node scripts/generate-templates.mjs`

- [ ] **Step 4: Run asset verification test**

Run: `pnpm --filter @videowand/web test -- test/TemplatesAssets.test.ts --reporter=dot`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/generate-templates.mjs apps/web/public/templates/ apps/web/test/TemplatesAssets.test.ts
git commit -m "feat(web): generate static PNG, SVG and layered PSD templates for 3438x1920 wall"
```

---

### Task 2: Template Manifest, Editable Standard Agent Prompt, and `TemplatesModal` Component

**Files:**
- Create: `apps/web/src/config/templates.ts`
- Create: `apps/web/src/config/agentPrompt.ts`
- Create: `apps/web/src/components/TemplatesModal.tsx`
- Test: `apps/web/test/TemplatesModal.test.tsx` (Create)

**Interfaces:**
- Consumes: Static files under `/templates/*`, `showToast` from `apps/web/src/components/ui/Toaster.tsx`, icons from `iconoir-react`.
- Produces:
  - `WALL_TEMPLATE_ITEMS: readonly TemplateDownloadItem[]` in `apps/web/src/config/templates.ts`.
  - `AGENT_STANDARD_PROMPT: string` in `apps/web/src/config/agentPrompt.ts`.
  - `TemplatesModal({ open, onClose }: { open: boolean; onClose: () => void })` in `apps/web/src/components/TemplatesModal.tsx`.

- [ ] **Step 1: Write failing tests in `apps/web/test/TemplatesModal.test.tsx`**

Test:
1. When `open={false}`, modal renders nothing.
2. When `open={true}`, displays fixed wall specs (`3438 × 1920`, `1080 × 1920`, `99 px`, `30 fps`, `Kein Ton`), software guidance mentioning **Adobe**, **DaVinci Resolve**, and **Affinity**, and zero mentions of `"Canva"`.
3. Renders download links (`<a download href="/templates/...">`) for all 4 static templates (PNG full, PNG single, SVG, PSD).
4. Renders `AGENT_STANDARD_PROMPT` and clicking `"Prompt kopieren"` calls `navigator.clipboard.writeText(AGENT_STANDARD_PROMPT)` and shows confirmation state (`"Kopiert"`).
5. Pressing `Escape` or clicking the close button calls `onClose`.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/web test -- test/TemplatesModal.test.tsx --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Implement config files and `TemplatesModal.tsx`**

1. Create `apps/web/src/config/templates.ts` exporting `TemplateDownloadItem` and `WALL_TEMPLATE_ITEMS` (listing the 4 static files with titles, software badges like `PNG`, `Adobe / Affinity / DaVinci`, `Illustrator / Affinity`, file paths, and concise software setup hints, plus a comment showing how to add future `.aep` / `.drp` / `.afdesign` files dropped into `apps/web/public/templates/`).
2. Create `apps/web/src/config/agentPrompt.ts` exporting `AGENT_STANDARD_PROMPT` with a clear top comment (`// Standard-Prompt hier direkt anpassen`) and a structured German draft prompt containing the exact fixed dimensions (`3438 × 1920 px`, 3× `1080 × 1920 px`, `99 px` Stege bei `x=1080–1179` & `x=2259–2358`, `30 fps`, kein Ton, max. 60 s, Export als PNG/MP4).
3. Create `apps/web/src/components/TemplatesModal.tsx`:
   - Accessible dialog overlay (`role="dialog"`, `aria-modal="true"`, Escape & backdrop dismiss, matching existing dark theme `bg-zinc-950 border-white/10`).
   - 3 clean sections: Eckdaten-Leiste, Vorlagen-Downloads (mit kurzen Hinweisen für Adobe, DaVinci Resolve, Affinity), und Standard-Prompt-Box mit Copy-Button (with `execCommand('copy')` fallback if `navigator.clipboard` is missing).

- [ ] **Step 4: Run tests**

Run: `pnpm --filter @videowand/web test -- test/TemplatesModal.test.tsx --reporter=dot`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/config/templates.ts apps/web/src/config/agentPrompt.ts apps/web/src/components/TemplatesModal.tsx apps/web/test/TemplatesModal.test.tsx
git commit -m "feat(web): add TemplatesModal with static downloads and copyable standard agent prompt"
```

---

### Task 3: Wire Header Trigger Button on Desktop (`UploadPage`) and Mobile (`MobileTopBar` / `MobileStudio`)

**Files:**
- Modify: `apps/web/src/pages/UploadPage.tsx`
- Modify: `apps/web/src/components/mobile/MobileTopBar.tsx`
- Modify: `apps/web/src/components/mobile/MobileStudio.tsx`
- Test: `apps/web/test/TemplatesHeaderTrigger.test.tsx` (Create)

**Interfaces:**
- Consumes: `TemplatesModal` from `apps/web/src/components/TemplatesModal.tsx`.
- Produces: Optional `onOpenTemplates?: () => void` prop on `MobileTopBar`; `"Vorlagen"` header button in Desktop `UploadPage` and Mobile `MobileTopBar` (plus `"Vorlagen & KI-Prompt"` menu entry).

- [ ] **Step 1: Write failing tests in `apps/web/test/TemplatesHeaderTrigger.test.tsx`**

Test:
1. Rendering `MobileTopBar` with `onOpenTemplates` renders a `"Vorlagen"` button that calls `onOpenTemplates` when clicked, AND includes `"Vorlagen & KI-Prompt"` in the `Menü` action menu.
2. Rendering `UploadPage` shows a `"Vorlagen"` button in the header actions; clicking it opens `TemplatesModal` (`role="dialog"` with `"Vorlagen"` heading) and closing it dismisses the dialog cleanly.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @videowand/web test -- test/TemplatesHeaderTrigger.test.tsx --reporter=dot`  
Expected: FAIL.

- [ ] **Step 3: Wire trigger button in Desktop & Mobile headers**

1. `apps/web/src/pages/UploadPage.tsx`: add `const [templatesOpen, setTemplatesOpen] = useState(false);`, add a `"Vorlagen"` ghost button (e.g. `Page` or `DownloadSquare` / `LayoutLeft` icon from `iconoir-react` + label) in `HeaderActions` right next to the Tutorial `?` button, and render `<TemplatesModal open={templatesOpen} onClose={() => setTemplatesOpen(false)} />`.
2. `apps/web/src/components/mobile/MobileTopBar.tsx`: add `onOpenTemplates?: () => void`, include `{ id: 'templates', label: 'Vorlagen & KI-Prompt', onSelect: onOpenTemplates }` in the `ActionMenu` items, and add an icon button next to `HelpCircle` (with `max-[374px]:hidden`).
3. `apps/web/src/components/mobile/MobileStudio.tsx`: add `templatesOpen` state, pass `onOpenTemplates={() => setTemplatesOpen(true)}` to `MobileTopBar`, and render `<TemplatesModal open={templatesOpen} onClose={() => setTemplatesOpen(false)} />`.

- [ ] **Step 4: Run Package 3 tests and web typecheck**

Run: `pnpm --filter @videowand/web test -- test/TemplatesAssets.test.ts test/TemplatesModal.test.tsx test/TemplatesHeaderTrigger.test.tsx --reporter=dot; pnpm --filter @videowand/web typecheck`  
Expected: PASS and 0 errors.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/pages/UploadPage.tsx apps/web/src/components/mobile/MobileTopBar.tsx apps/web/src/components/mobile/MobileStudio.tsx apps/web/test/TemplatesHeaderTrigger.test.tsx
git commit -m "feat(web): add Vorlagen header trigger for templates and agent prompt modal"
```
