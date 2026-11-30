type RoomCapacityListener = (botId?: string) => void;

export class RoomMemberLock {
  private readonly holders = new Map<string, Set<string>>();
  private readonly listeners = new Set<RoomCapacityListener>();

  threads(botId: string): ReadonlySet<string> | undefined {
    return this.holders.get(botId);
  }

  claim(botId: string, threadId: string): void {
    const threads = this.holders.get(botId) ?? new Set<string>();
    threads.add(threadId);
    this.holders.set(botId, threads);
  }

  release(botId: string, threadId: string): boolean {
    if (!this.remove(botId, threadId)) return false;
    this.capacityChanged(botId);
    return true;
  }

  releaseThread(threadId: string): boolean {
    const released = [...this.holders.keys()].filter((botId) => this.remove(botId, threadId));
    for (const botId of released) this.capacityChanged(botId);
    return released.length > 0;
  }

  private remove(botId: string, threadId: string): boolean {
    const threads = this.holders.get(botId);
    if (!threads?.delete(threadId)) return false;
    if (threads.size === 0) this.holders.delete(botId);
    return true;
  }

  onCapacityChange(listener: RoomCapacityListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  capacityChanged(botId?: string): void {
    // oxlint-disable-next-line unicorn/no-useless-spread
    for (const listener of [...this.listeners]) {
      try {
        listener(botId);
      } catch {
      }
    }
  }
}
