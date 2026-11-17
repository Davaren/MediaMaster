import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  decryptFileBytes,
  encryptFileBytes,
  setupVaultCrypto,
  unlockVaultCrypto,
  rewrapVaultCrypto,
  SECURE_VAULT_MAGIC,
} from "./secureVault.js";

test("encrypt/decrypt file bytes round-trip", () => {
  const dek = Buffer.alloc(32, 7);
  const plain = Buffer.from("hello secure media");
  const blob = encryptFileBytes(dek, plain);
  assert.ok(blob.subarray(0, 4).equals(SECURE_VAULT_MAGIC));
  assert.notEqual(blob.toString("utf8"), plain.toString("utf8"));
  assert.deepEqual(decryptFileBytes(dek, blob), plain);
});

test("wrong DEK fails decrypt", () => {
  const blob = encryptFileBytes(Buffer.alloc(32, 1), Buffer.from("secret"));
  assert.throws(() => decryptFileBytes(Buffer.alloc(32, 2), blob));
});

test("setup/unlock passphrase wraps DEK", async () => {
  const setup = await setupVaultCrypto("correct-horse");
  const dek = await unlockVaultCrypto("correct-horse", {
    catalog_id: "c",
    salt: setup.salt,
    wrapped_dek: setup.wrappedDek,
    kdf_n: setup.kdf.n,
    kdf_r: setup.kdf.r,
    kdf_p: setup.kdf.p,
    created_at: Date.now(),
  });
  assert.deepEqual(dek, setup.dek);
  await assert.rejects(
    () =>
      unlockVaultCrypto("wrong-pass", {
        catalog_id: "c",
        salt: setup.salt,
        wrapped_dek: setup.wrappedDek,
        kdf_n: setup.kdf.n,
        kdf_r: setup.kdf.r,
        kdf_p: setup.kdf.p,
        created_at: Date.now(),
      }),
    (e: unknown) => (e as { code?: string }).code === "vault_wrong_passphrase",
  );
});

test("change passphrase rewraps same DEK", async () => {
  const setup = await setupVaultCrypto("old-pass");
  const row = {
    catalog_id: "c",
    salt: setup.salt,
    wrapped_dek: setup.wrappedDek,
    kdf_n: setup.kdf.n,
    kdf_r: setup.kdf.r,
    kdf_p: setup.kdf.p,
    created_at: Date.now(),
  };
  const next = await rewrapVaultCrypto("old-pass", "new-pass", row);
  assert.deepEqual(next.dek, setup.dek);
  const unlocked = await unlockVaultCrypto("new-pass", {
    ...row,
    salt: next.salt,
    wrapped_dek: next.wrappedDek,
    kdf_n: next.kdf.n,
    kdf_r: next.kdf.r,
    kdf_p: next.kdf.p,
  });
  assert.deepEqual(unlocked, setup.dek);
});

test("ingest secure upload writes ciphertext not plaintext", async () => {
  const { CatalogService } = await import("./service.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-vault-"));
  try {
    const service = new CatalogService(dir);
    const profileId = "profile-test";
    await service.setupSecureVault(profileId, "vault-pass");
    const status = service.secureVaultStatus(profileId);
    assert.equal(status.configured, true);
    assert.equal(status.unlocked, true);
    assert.ok(status.catalogId);

    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
      0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
      0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0a, 0x0c, 0x14, 0x0d, 0x0c, 0x0b, 0x0b, 0x0c, 0x19, 0x12,
      0x13, 0x0f, 0x14, 0x1d, 0x1a, 0x1f, 0x1e, 0x1d, 0x1a, 0x1c, 0x1c, 0x20, 0x24, 0x2e, 0x27, 0x20,
      0x22, 0x2c, 0x23, 0x1c, 0x1c, 0x28, 0x37, 0x29, 0x2c, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1f, 0x27,
      0x39, 0x3d, 0x38, 0x32, 0x3c, 0x2e, 0x33, 0x34, 0x32, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01,
      0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0xff, 0xc4, 0x00, 0x14,
      0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0xff, 0xd9,
    ]);

    const batch = service.startUpload({
      id: "up1",
      profileId,
      locationId: "",
      catalogId: status.catalogId!,
      albumId: null,
      duplicatePolicy: "skip",
      secure: true,
      files: [{ name: "secret.jpg", relativePath: "secret.jpg", state: "pending" }],
    });
    const file = await service.uploadFileBytes({
      uploadId: batch.id,
      index: 0,
      relativePath: "secret.jpg",
      bytes: jpeg,
    });
    assert.equal(file.state, "success");
    assert.ok(file.fileId);

    const encPath = path.join(dir, "profiles", profileId, "secure-vault", "files", `${file.fileId}.mmenc`);
    assert.ok(fs.existsSync(encPath));
    const onDisk = fs.readFileSync(encPath);
    assert.ok(onDisk.subarray(0, 4).equals(SECURE_VAULT_MAGIC));
    assert.equal(onDisk.includes(jpeg.subarray(0, 8)), false);

    const media = await service.resolveMediaPath(status.catalogId!, file.fileId!, "original", profileId);
    assert.ok(media);
    assert.deepEqual(fs.readFileSync(media!.path), jpeg);

    service.lockSecureVault(profileId);
    await assert.rejects(
      () => service.resolveMediaPath(status.catalogId!, file.fileId!, "original", profileId),
      (e: unknown) => (e as { code?: string }).code === "vault_locked",
    );

    const normal = service.query([], profileId, { sort: "newest" }, "block_nsfw");
    assert.equal(normal.items.some((i) => i.id === file.fileId), false);

    await service.unlockSecureVault(profileId, "vault-pass");
    const vaultQuery = service.query([], profileId, { secureVault: true, sort: "newest" }, "block_nsfw");
    assert.equal(vaultQuery.items.some((i) => i.id === file.fileId), true);
    service.shutdown();
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* Windows may keep locks briefly */
    }
  }
});
