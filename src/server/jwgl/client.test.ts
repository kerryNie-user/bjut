import { constants, generateKeyPairSync, privateDecrypt } from "node:crypto";

import { describe, expect, it } from "vitest";

import { encryptPassword } from "./client.js";

describe("Zhengfang password encryption", () => {
  it("uses RSA PKCS#1 v1.5 with the supplied public key", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const jwk = publicKey.export({ format: "jwk" });
    if (jwk.n === undefined || jwk.e === undefined) throw new Error("RSA JWK 缺少 n/e");

    const encrypted = encryptPassword("secret", { modulus: jwk.n, exponent: jwk.e });
    const decrypted = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(encrypted, "base64"),
    );

    expect(decrypted.toString("utf8")).toBe("secret");
  });
});
