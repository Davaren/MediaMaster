import { useEffect, useState } from "react";
import { clientApi } from "../api";

type Props = {
  name: string;
  faceId?: string | null;
  /** When set, prefer durable /people/:id/avatar (survives face clears). */
  personId?: string | null;
  size?: "sm" | "md" | "lg";
  className?: string;
};

const SIZE_PX = { sm: 32, md: 40, lg: 72 } as const;

/** Circular portrait for a person — durable avatar, face crop, or initial. */
export function PersonAvatar({ name, faceId, personId, size = "md", className }: Props) {
  const [stage, setStage] = useState<"avatar" | "crop" | "done">("avatar");
  useEffect(() => {
    setStage(personId ? "avatar" : faceId ? "crop" : "done");
  }, [faceId, personId]);

  const px = SIZE_PX[size];
  const sizeClass =
    size === "sm" ? " people-avatar-sm" : size === "lg" ? " people-avatar-lg" : "";
  const avatarClass = `people-avatar${sizeClass}${className ? ` ${className}` : ""}`;
  const letter = name.trim().charAt(0).toUpperCase() || "?";

  let src: string | null = null;
  if (stage === "avatar" && personId) src = clientApi.personAvatarUrl(personId);
  else if ((stage === "crop" || (stage === "avatar" && !personId)) && faceId) {
    src = clientApi.faceCropUrl(faceId);
  }

  if (!src) {
    return (
      <span className={`${avatarClass} people-avatar-fallback`} aria-hidden>
        {letter}
      </span>
    );
  }

  return (
    <img
      className={`${avatarClass} people-avatar-img`}
      src={src}
      alt=""
      width={px}
      height={px}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (stage === "avatar" && faceId) setStage("crop");
        else setStage("done");
      }}
    />
  );
}
