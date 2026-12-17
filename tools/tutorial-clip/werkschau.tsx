// Beispiel Clip: Beispiel-Clip fuer das Onboarding-Tutorial (Videowand), HSBI-Corporate-Design.
// 30 s, 900 Frames, 30 fps, 3438x1920 (3 Hochformat-Monitore je 1080 px, Stege 99 px).
// Felder bei x = 0 / 1179 / 2358. Text und Logo liegen mit >= 90 px Rand in den Feldern; Text bewegt sich nur vertikal.
// Alle Bewegungen: easeInOutCubic. Szenen: A 0-240 | B 240-450 | C 450-660 | A' 660-900 (= Frame 0, loopbar).
import { AbsoluteFill, Composition, Img, interpolate, registerRoot, staticFile, useCurrentFrame } from "raea";

const C = {
  bordeaux: "#78232D", blau: "#6EAFC8", gruen: "#9BAF87", rose: "#C8A591", sand: "#D7D2C3",
  schwarz: "#000000", weiss: "#FFFFFF", hell: "#F2F2F2", grau: "#7F7F7F",
};
const W = 3438, H = 1920, FPW = 1080;
const PX = [0, 1179, 2358];
const M = 90;
const FONT = "'HSBI Lausanne', sans-serif";
const FACES = [300, 500, 800].map((w) =>
  `@font-face{font-family:'HSBI Lausanne';font-weight:${w};src:url(${staticFile(`fonts/HSBILausanne-${w}.otf`)});}`).join("\n");

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const move = (f: number, from: number, len: number) => easeInOut(interpolate(f, [from, from + len], [0, 1], clamp));

const STARTS = [0, 240, 450, 660];
const TRAVEL = 90;  // px vertikal
const LEN = 24;     // Frames je Bewegung (0,8 s)

/** Text-Block: gleitet von unten herein (ab `inAt`), nach oben hinaus (ab `outAt`). Nur vertikal, bleibt im Feld. */
function Item({ f, inAt, outAt, row = 0, style, children }: {
  f: number; inAt: number; outAt?: number; row?: number; style: React.CSSProperties; children: React.ReactNode;
}) {
  const pin = move(f, inAt + row * 4, LEN);
  const pout = outAt === undefined ? 0 : move(f, outAt + row * 4, LEN);
  return (
    <div style={{ position: "absolute", opacity: pin * (1 - pout), transform: `translateY(${(1 - pin) * TRAVEL - pout * TRAVEL}px)`, ...style }}>
      {children}
    </div>
  );
}

function Panel({ i, children }: { i: number; children: React.ReactNode }) {
  return <div style={{ position: "absolute", left: PX[i], top: 0, width: FPW, height: H, overflow: "hidden", fontFamily: FONT }}>{children}</div>;
}

const txt = (size: number, color: string, weight = 800, extra: React.CSSProperties = {}): React.CSSProperties =>
  ({ fontSize: size, fontWeight: weight, color, lineHeight: 1, letterSpacing: -size * 0.01, whiteSpace: "nowrap", ...extra });

function Logo({ f, inAt, outAt, dark, top }: { f: number; inAt: number; outAt?: number; dark: boolean; top: number }) {
  return (
    <Item f={f} inAt={inAt} outAt={outAt} style={{ left: M, top }}>
      <Img src={staticFile(dark ? "assets/hsbi-logo-schwarz.svg" : "assets/hsbi-logo-weiss.svg")} style={{ width: 420, height: 86 }} />
    </Item>
  );
}

/** Zeitpunkte einer Szene k: Einblendung ab Start+16 (gestaffelt je Feld), Ausblendung vor dem naechsten Start. */
function timing(k: number, i: number) {
  const s = STARTS[k];
  const inAt = k === 0 ? -200 : s + 16 + i * 6;
  const next = STARTS[k + 1];
  const outAt = next === undefined ? undefined : next - 56 + i * 4;
  return { inAt, outAt };
}

function Scene({ k, f }: { k: number; f: number }) {
  const drift = Math.sin((2 * Math.PI * f) / 900);
  const t = (i: number) => timing(k, i);
  if (k === 0 || k === 3) {
    return (
      <AbsoluteFill style={{ background: C.sand }}>
        <div style={{ position: "absolute", left: 0, top: 1240, width: W, height: 160, background: C.bordeaux }} />
        <Panel i={0}>
          <Item f={f} {...t(0)} style={{ left: M, top: 380 }}>
            <div style={txt(190, C.bordeaux)}>Beispiel</div>
            <div style={txt(190, C.bordeaux)}>Clip</div>
          </Item>
          <Logo f={f} {...t(0)} dark top={1660} />
        </Panel>
        <Panel i={1}>
          <Item f={f} {...t(1)} style={{ left: M, top: 380 }}>
            <div style={txt(210, C.schwarz)}>Do, 21.</div>
            <div style={txt(210, C.bordeaux)}>Januar</div>
            <div style={txt(210, C.schwarz)}>2027</div>
          </Item>
          <Item f={f} {...t(1)} row={1} style={{ left: M, top: 1520 }}><div style={txt(110, C.bordeaux)}>Eintritt frei</div></Item>
        </Panel>
        <Panel i={2}>
          <Item f={f} {...t(2)} style={{ left: M, top: 330 }}>
            <div style={txt(440, C.bordeaux)}>18</div>
            <div style={txt(300, C.schwarz)}>Uhr</div>
          </Item>
          <Item f={f} {...t(2)} row={1} style={{ left: M, top: 1520 }}><div style={txt(100, C.schwarz, 500)}>Lampingstraße 3</div></Item>
        </Panel>
      </AbsoluteFill>
    );
  }
  if (k === 1) {
    const fields = [C.bordeaux, C.blau, C.gruen];
    return (
      <AbsoluteFill style={{ background: C.sand }}>
        {PX.map((x, i) => <div key={i} style={{ position: "absolute", left: x, top: 0, width: FPW, height: H, background: fields[i] }} />)}
        <div style={{ position: "absolute", left: 0, top: 1470, width: W, height: 110, background: C.hell }} />
        <Panel i={0}>
          <Item f={f} {...t(0)} style={{ left: M, top: 420 }}>
            <div style={txt(170, C.weiss)}>Do,</div>
            <div style={txt(170, C.weiss)}>21. Januar</div>
            <div style={txt(170, C.sand, 300)}>2027</div>
          </Item>
        </Panel>
        <Panel i={1}>
          <Item f={f} {...t(1)} style={{ left: M, top: 300 }}>
            <div style={txt(760, C.schwarz, 800, { letterSpacing: -20 })}>18</div>
            <div style={txt(300, C.weiss)}>Uhr</div>
          </Item>
        </Panel>
        <Panel i={2}>
          <Item f={f} {...t(2)} style={{ left: M, top: 420 }}>
            <div style={txt(110, C.schwarz, 500)}>Lampingstraße 3</div>
          </Item>
          <Item f={f} {...t(2)} row={1} style={{ left: M, top: 640 }}>
            <div style={txt(230, C.schwarz)}>Eintritt</div>
            <div style={txt(230, C.schwarz)}>frei</div>
          </Item>
          <Logo f={f} {...t(2)} dark top={1660} />
        </Panel>
      </AbsoluteFill>
    );
  }
  // k === 2: Bordeaux-Scheibe greift ueber die Stege
  const r = 660;
  return (
    <AbsoluteFill style={{ background: C.rose }}>
      <div style={{ position: "absolute", left: 1719 - r, top: 960 - r + drift * 40, width: r * 2, height: r * 2, borderRadius: "50%", background: C.bordeaux }} />
      <Panel i={0}>
        <Item f={f} {...t(0)} style={{ left: M, top: 1250 }}>
          <div style={txt(190, C.schwarz)}>Beispiel</div>
          <div style={txt(190, C.schwarz)}>Clip</div>
        </Item>
      </Panel>
      <Panel i={1}>
        <Item f={f} {...t(1)} style={{ left: M, top: 700 }}>
          <div style={txt(190, C.weiss)}>Eintritt</div>
          <div style={txt(190, C.weiss)}>frei</div>
        </Item>
        <Logo f={f} {...t(1)} dark top={1740} />
      </Panel>
      <Panel i={2}>
        <Item f={f} {...t(2)} style={{ left: M, top: 1250 }}>
          <div style={txt(105, C.schwarz)}>Do, 21. Januar</div>
          <div style={txt(105, C.schwarz)}>2027</div>
          <div style={txt(105, C.bordeaux, 800, { marginTop: 30 })}>18 Uhr</div>
          <div style={txt(76, C.schwarz, 500, { marginTop: 30 })}>Lampingstraße 3</div>
        </Item>
      </Panel>
    </AbsoluteFill>
  );
}

function BeispielClip() {
  const f = useCurrentFrame();
  return (
    <AbsoluteFill style={{ background: C.sand }}>
      <style>{FACES}</style>
      {STARTS.map((s, k) => {
        const next = STARTS[k + 1];
        if (f < s - 12 || (next !== undefined && f > next + 25)) return null;
        // Vollbreite Farbflaeche (inkl. durchgehendem Band) gleitet von rechts ueber alle drei Felder
        const dx = k === 0 ? 0 : (1 - move(f, s - 12, 36)) * W;
        return (
          <div key={k} style={{ position: "absolute", left: 0, top: 0, width: W, height: H, transform: `translateX(${dx}px)` }}>
            <Scene k={k} f={f} />
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

registerRoot(() => (
  <Composition id="werkschau" width={W} height={H} fps={30} durationInFrames={900} component={BeispielClip} />
));
