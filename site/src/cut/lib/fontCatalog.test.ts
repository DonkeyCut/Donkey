import { expect, test } from "bun:test";
import manifest from "../../../public/cut-fonts/manifest.json";
import { GOOGLE_FONTS, fontKind, scriptFamily, scriptFamilyOf } from "./fontCatalog";

// The catalog's weights are the faces staged for the page, so a font
// suggestion never offers a weight the page would draw synthesized.

const faces = (style: "normal" | "italic") =>
  new Set(
    manifest.flatMap((entry) =>
      entry.id ? entry.faces.filter((f) => f.style === style).map((f) => `${entry.id}/${f.weight}`) : []
    )
  );

test("every bundled family lists the weights the page declares", () => {
  const listed = new Set(GOOGLE_FONTS.flatMap((f) => f.weights.map((w) => `${f.id}/${w}`)));
  expect(listed).toEqual(faces("normal"));
  const italics = new Set(GOOGLE_FONTS.flatMap((f) => (f.italics ?? []).map((w) => `${f.id}/${w}`)));
  expect(italics).toEqual(faces("italic"));
});

test("every bundled family says what kind of face it is", () => {
  for (const f of GOOGLE_FONTS) {
    expect(["serif", "sans", "script", "display", "mono"]).toContain(f.kind);
    expect(f.look.length).toBeGreaterThan(3);
  }
  expect(fontKind("libre-caslon-condensed")).toBe("serif");
  // The system set is classed too.
  expect(fontKind("serif")).toBe("serif");
  expect(fontKind("sf")).toBe("sans");
});

test("a title falls back to the family of its script", () => {
  expect(scriptFamily("믿음이 적은 자여")).toBe("Noto Sans KR");
  // Kanji beside kana is Japanese; Han characters alone are Chinese.
  expect(scriptFamily("今日は晴れ")).toBe("Noto Sans JP");
  expect(scriptFamily("我们走吧")).toBe("Noto Sans SC");
  expect(scriptFamily("Peter walks on the water")).toBeUndefined();
  expect(scriptFamilyOf("noto-sans-kr")).toBe("Noto Sans KR");
  expect(scriptFamilyOf("inter")).toBeUndefined();
});
