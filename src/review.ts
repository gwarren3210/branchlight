import type { Change } from "./git";
export class Review {
  readonly reviewed = new Map<string, string>();
  constructor(
    readonly changes: Change[],
    saved: Record<string, string> = {},
  ) {
    for (const change of changes)
      if (saved[change.path] === change.version)
        this.reviewed.set(change.path, change.version);
  }
  toggle(change: Change) {
    if (this.reviewed.delete(change.path)) return false;
    this.reviewed.set(change.path, change.version);
    return true;
  }
  afterResolution({ path, visible }: { path: string; visible: Change[] }) {
    if (visible.length < 2 || !visible.some((file) => file.path === path))
      return;
    return this.step({ path, visible });
  }
  step({
    path,
    visible,
    direction = 1,
    skipReviewed = false,
  }: {
    path?: string;
    visible: Change[];
    direction?: number;
    skipReviewed?: boolean;
  }) {
    const index = visible.findIndex((c) => c.path === path);
    const start = index < 0 && direction < 0 ? 0 : index;
    for (let i = 1; i <= visible.length; i++) {
      const item =
        visible[(start + i * direction + visible.length) % visible.length];
      if (!skipReviewed || !this.reviewed.has(item.path)) return item;
    }
  }
}
