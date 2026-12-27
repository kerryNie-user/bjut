/// <reference types="vitest/jsdom" />
import "@testing-library/jest-dom/vitest";
import { beforeEach, vi } from "vitest";

beforeEach(() => {
  if (typeof jsdom === "undefined") return;
  // Node can expose a different localStorage object. Use the isolated browser stores.
  vi.stubGlobal("localStorage", jsdom.window.localStorage);
  window.localStorage.clear();
  window.sessionStorage.clear();
});
