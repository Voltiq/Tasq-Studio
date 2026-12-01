import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { de } from "./de";
import { es } from "./es";
import { fr } from "./fr";
import { setLanguage, t, te } from "./i18n";

/** Strings that stay the same in every language: names, units and the like. */
const SAME = /^(Tasq|Studio|Tasq Studio|English|Deutsch|Español|Français|JSON|PID|GPU|CPU \{0\}|GPU \{0\})$/;
const technical = (k: string) => SAME.test(k) || !/[A-Za-z]{3}/.test(k.replace(/\{\d+\}/g, ""));
const keys: string[] = JSON.parse(execFileSync("node", ["scripts/i18n-wrap.mjs", "--keys"], { encoding: "utf8" }));
const holes = (s: string) => [...new Set([...s.matchAll(/\{(\d+)\}/g)].map((m) => m[1]))].sort().join();

describe.each([
  ["German", de],
  ["Spanish", es],
  ["French", fr],
])("%s", (_, table) => {
  it("has every interface string", () => {
    expect(keys.length).toBeGreaterThan(380);
    const missing = keys.filter((k) => !(k in table) && !technical(k));
    expect(missing).toEqual([]);
  });

  it("keeps the placeholders of every string", () => {
    const wrong = Object.entries(table).filter(([en, own]) => holes(en) !== holes(own));
    expect(wrong.map(([en]) => en)).toEqual([]);
  });

  it("has the strings that only come from the Rust side, like German", () => {
    const missing = Object.keys(de).filter((k) => !(k in table));
    expect(missing).toEqual([]);
  });
});

describe("translation", () => {
  it("translates, fills in and falls back", () => {
    setLanguage("de");
    expect(t("End {0}?", "Notepad")).toBe("Notepad beenden?");
    expect(t("Not in the table {0}", "x")).toBe("Not in the table x");
    setLanguage("en");
    expect(t("End {0}?", "Notepad")).toBe("End Notepad?");
  });

  it("translates messages from the Rust side", () => {
    setLanguage("de");
    expect(te("The process has already ended.")).toBe("Der Prozess wurde bereits beendet.");
    // Numbers and quoted names are placeholders.
    expect(te("The service didn't stop within 15 seconds.")).toBe("Der Dienst wurde nicht innerhalb von 15 Sekunden beendet.");
    expect(te("Windows can't find “notepadd”.")).toBe("Windows kann “notepadd” nicht finden.");
    expect(te("A startup app called “My Tool 2” is already there. Choose another name.")).toBe(
      "Eine Autostart-App namens “My Tool 2” gibt es bereits. Wählen Sie einen anderen Namen.",
    );
    expect(te("Something the table does not know")).toBe("Something the table does not know");
    setLanguage("fr");
    expect(te("Cancelled.")).toBe("Annulé.");
    setLanguage("es");
    expect(t("{0} processes", 12)).toBe("12 procesos");
    setLanguage("en");
    expect(te("The process has already ended.")).toBe("The process has already ended.");
  });
});
