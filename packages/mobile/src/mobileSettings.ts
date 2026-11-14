export const STORAGE_AUTO_UPLOAD = "mm.mobile.autoUpload";
export const STORAGE_UNMETERED_ONLY = "mm.mobile.unmeteredOnly";

export type MobileUploadFlags = {
  autoUpload: boolean;
  unmeteredOnly: boolean;
};

export function readMobileUploadFlags(storage: Pick<Storage, "getItem">): MobileUploadFlags {
  return {
    autoUpload: storage.getItem(STORAGE_AUTO_UPLOAD) === "1",
    unmeteredOnly: storage.getItem(STORAGE_UNMETERED_ONLY) !== "0",
  };
}

export function writeMobileUploadFlags(
  flags: MobileUploadFlags,
  storage: Pick<Storage, "setItem">,
): void {
  storage.setItem(STORAGE_AUTO_UPLOAD, flags.autoUpload ? "1" : "0");
  storage.setItem(STORAGE_UNMETERED_ONLY, flags.unmeteredOnly ? "1" : "0");
}