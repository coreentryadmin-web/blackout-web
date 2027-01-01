import { test } from "node:test";
import assert from "node:assert/strict";
import { companyIcon, iconUrl } from "./company-icon";

test("our key only ever goes to the provider", () => {
  const base = "https://api.massive.com";
  assert.equal(iconUrl("https://api.polygon.io/v1/reference/company-branding/a.png", base)?.host, "api.polygon.io");
  for (const bad of ["https://evil.example/a.png", "http://api.massive.com/a.png", "https://api.massive.com.evil.example/a.png", "", undefined]) assert.equal(iconUrl(bad, base), null);
});

test("names off the radar are refused without asking the provider", async () => {
  assert.equal(await companyIcon("../../v1/x"), null);
  assert.equal(await companyIcon("SPX"), null);
});
