/** Standard content tags that mark an item NSFW for hide / filter / review. */
export const NSFW_CONTENT_TAGS = ["nsfw", "nudity"] as const;

export type NsfwContentTag = (typeof NSFW_CONTENT_TAGS)[number];

export function isNsfwContentTag(tag: string): boolean {
  const t = tag.trim().toLowerCase();
  return (NSFW_CONTENT_TAGS as readonly string[]).includes(t);
}

/** True when any tag is an NSFW content tag (any casing). */
export function tagsIndicateNsfw(tags: readonly string[]): boolean {
  return tags.some((t) => isNsfwContentTag(t));
}
