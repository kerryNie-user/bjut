export type NoticeSpace = { right: number; width: number };
export type NoticeRequest = { id: number; width: number; minWidth?: number; progress?: boolean; changed?: boolean };
export const noticeGap = 12;
export const moreWidth = 40;
const minMessage = 112;

type Request = { id: number; width: number; min: number };

// Reserve a readable message next to a running task. On phones the task can
// move into the overflow list until the temporary feedback has disappeared.
function fitRequests(requests: readonly NoticeRequest[], capacity: number) {
  const message = requests.find((request) => !request.progress);
  const room = Math.min(minMessage, Math.max(72, capacity));
  const result: Request[] = [];
  for (const request of requests) {
    const min = Math.min(request.width, request.minWidth ?? room);
    let width = Math.ceil(request.width);
    if (request.progress) {
      const available = capacity - noticeGap - Math.min(message?.width ?? minMessage, minMessage);
      if (available >= min) width = Math.min(width, available);
      else if (message) continue;
    }
    result.push({ id: request.id, min, width });
  }
  return result;
}

// Keep a dedicated space for "…" even when the queue is empty. Distances
// start at the right edge, so dismissing a neighbor never shifts a live card.
export class NoticeAllocator {
  private allocations = new Map<number, NoticeSpace>();
  private capacity = 0;

  layout(width: number, requests: readonly NoticeRequest[], foreground?: number): ReadonlyMap<number, NoticeSpace> {
    const capacity = Math.max(0, Math.floor(width) - moreWidth - noticeGap);
    const eligible = fitRequests(requests, capacity);
    const next = new Map<number, NoticeSpace>();
    for (const request of eligible) {
      const slot = this.allocations.get(request.id);
      if (!slot) continue;
      const width = Math.min(slot.width, request.width, capacity - slot.right);
      if (width >= request.min)
        next.set(request.id, width === slot.width ? slot : { right: slot.right, width });
    }

    const occupied = [...next.values()].sort((a, b) => a.right - b.right);
    const limit = (index: number) => {
      const neighbor = occupied[index];
      return neighbor ? neighbor.right - noticeGap : capacity;
    };
    for (const request of eligible) {
      const current = next.get(request.id);
      if (current) {
        // Restore clipped text without displacing another notification.
        if (current.width < request.width && (capacity > this.capacity || requests.some(r => r.id === request.id && r.changed))) {
          const index = occupied.indexOf(current);
          const width = Math.min(request.width, limit(index + 1) - current.right);
          if (width > current.width) {
            const larger = { right: current.right, width };
            next.set(request.id, larger);
            occupied[index] = larger;
          }
        }
        continue;
      }

      // Prefer the first gap that fits in full, then the largest readable gap.
      let right = 0;
      let index = 0;
      let best: NoticeSpace | undefined;
      for (let i = 0; i <= occupied.length; i++) {
        const available = limit(i) - right;
        if (available >= request.min && available > (best?.width ?? 0)) {
          best = { right, width: Math.min(request.width, available) };
          index = i;
          if (available >= request.width) break;
        }
        const neighbor = occupied[i];
        if (neighbor) right = neighbor.right + neighbor.width + noticeGap;
      }
      if (!best) continue;
      next.set(request.id, best);
      occupied.splice(index, 0, best);
    }
    // Keep the most recent action visible even on a phone full of passive status reads.
    if (foreground != null && !next.has(foreground)) {
      const front = requests.find(r => r.id === foreground);
      if (front && !front.progress && capacity >= 72) {
        const width = Math.min(capacity, front.width);
        for (const [id, slot] of next) if (slot.right < width + noticeGap) next.delete(id);
        next.set(foreground, { right: 0, width });
      }
    }
    this.capacity = capacity;
    this.allocations = next;
    return next;
  }
}
