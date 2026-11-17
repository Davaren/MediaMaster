import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyAndroidMediaPath,
  classifyIosMediaSource,
  isSkippedBackupMediaPath,
} from "./classify.js";

test("classifyAndroidMediaPath maps DCIM and downloads to camera", () => {
  assert.equal(classifyAndroidMediaPath("DCIM/Camera/IMG_001.jpg"), "camera");
  assert.equal(classifyAndroidMediaPath("DCIM/Screenshots/shot.png"), "camera");
  assert.equal(classifyAndroidMediaPath("Download/vacation.mp4"), "camera");
});

test("classifyAndroidMediaPath maps messaging and music paths", () => {
  assert.equal(classifyAndroidMediaPath("data/com.android.providers.telephony/app_parts/a.jpg"), "messages");
  assert.equal(classifyAndroidMediaPath("Media/audio/song.mp3"), "music");
});

test("classifyAndroidMediaPath maps WhatsApp Telegram vault share paths to messages", () => {
  assert.equal(classifyAndroidMediaPath("WhatsApp/Media/WhatsApp Images/IMG.jpg"), "messages");
  assert.equal(classifyAndroidMediaPath("Android/media/com.whatsapp/WhatsApp/Media/x.mp4"), "messages");
  assert.equal(classifyAndroidMediaPath("Telegram/Telegram Images/photo.jpg"), "messages");
  assert.equal(classifyAndroidMediaPath("data/com.kii.safe/files/hidden.jpg"), "messages");
  assert.equal(classifyAndroidMediaPath("SHAREit/download/pic.png"), "messages");
});

test("classifyIosMediaSource indexes messenger AppDomain media", () => {
  assert.equal(
    classifyIosMediaSource("AppDomain-net.whatsapp.WhatsApp", "Documents/Media/photo.jpg"),
    "messages",
  );
});

test("classifyAndroidMediaPath skips cache and thumbnails", () => {
  assert.equal(classifyAndroidMediaPath("DCIM/.thumbnails/x.jpg"), null);
  assert.equal(isSkippedBackupMediaPath("foo/cache/bar.jpg"), true);
});

test("classifyIosMediaSource keeps camera SMS music and drops app sandboxes", () => {
  assert.equal(classifyIosMediaSource("CameraRollDomain", "Media/DCIM/100APPLE/IMG_1.HEIC"), "camera");
  assert.equal(
    classifyIosMediaSource("MediaDomain", "Library/SMS/Attachments/ab/cd/file.jpg"),
    "messages",
  );
  assert.equal(classifyIosMediaSource("MediaDomain", "iTunes_Control/Music/01/track.m4a"), "music");
  assert.equal(
    classifyIosMediaSource("AppDomain-com.example.app", "Documents/photo.jpg"),
    null,
  );
});

test("classifyIosMediaSource skips PhotoData thumbnails and cloud stubs", () => {
  assert.equal(
    classifyIosMediaSource(
      "CameraRollDomain",
      "Media/PhotoData/Thumbnails/V2/PhotoData/PhotoCloudSharingData/x/100CLOUD/IMG_0008.JPG",
    ),
    null,
  );
  assert.equal(
    classifyIosMediaSource(
      "CameraRollDomain",
      "Media/PhotoData/Thumbnails/V2/DCIM/104APPLE/IMG_4073.JPG",
    ),
    null,
  );
  assert.equal(
    classifyIosMediaSource(
      "CameraRollDomain",
      "Media/PhotoData/Metadata/PhotoData/Sync/100SYNCD/IMG_0008.JPG",
    ),
    "camera",
  );
  assert.equal(
    isSkippedBackupMediaPath("Media/PhotoData/Thumbnails/V2/DCIM/104APPLE/IMG_4073.JPG"),
    true,
  );
});
