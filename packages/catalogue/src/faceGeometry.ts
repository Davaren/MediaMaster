/** IoU above this treats two face boxes as the same detection. Matches AI NMS. */
export const FACE_OVERLAP_IOU = 0.45;

export type FaceBoxLike = { x: number; y: number; w: number; h: number };

export function faceBoxIou(a: FaceBoxLike, b: FaceBoxLike): number {
  const ax2 = a.x + a.w;
  const ay2 = a.y + a.h;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;
  const xx1 = Math.max(a.x, b.x);
  const yy1 = Math.max(a.y, b.y);
  const xx2 = Math.min(ax2, bx2);
  const yy2 = Math.min(ay2, by2);
  const inter = Math.max(0, xx2 - xx1) * Math.max(0, yy2 - yy1);
  const union = Math.max(0, a.w) * Math.max(0, a.h) + Math.max(0, b.w) * Math.max(0, b.h) - inter;
  return union <= 0 ? 1 : inter / union;
}

export function facesOverlap(
  a: FaceBoxLike,
  b: FaceBoxLike,
  iouThreshold = FACE_OVERLAP_IOU,
): boolean {
  return faceBoxIou(a, b) >= iouThreshold;
}
