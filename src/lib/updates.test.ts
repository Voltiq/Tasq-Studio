import { describe, expect, it } from "vitest";
import { notesText } from "./updates";

describe("release notes", () => {
  it("keeps the changelog and drops the download instructions meant for the web page", () => {
    const body = "Intro.\r\n\r\n### Added\n- One\n- Two\n\n**Install:** download `Tasq.Studio_1.2.0_x64-setup.exe` below.";
    expect(notesText(body)).toBe("Intro.\n\n### Added\n- One\n- Two");
    expect(notesText(undefined)).toBe("");
  });
});
