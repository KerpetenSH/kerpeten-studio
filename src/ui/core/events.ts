import type { StudioEvent } from "../../shared/types/api.ts";

export class EventClient {
  private lastId = 0;

  private controller: AbortController | null = null;

  private stopped = false;

  public start(getToken: () => string | null, onEvent: (event: StudioEvent) => void): void {
    this.stopped = false;
    void this.loop(getToken, onEvent);
  }

  public stop(): void {
    this.stopped = true;
    this.controller?.abort();
  }

  private async loop(getToken: () => string | null, onEvent: (event: StudioEvent) => void): Promise<void> {
    while (!this.stopped) {
      const token = getToken();

      if (token === null) {
        await this.sleep(1000);
        continue;
      }

      const controller = new AbortController();

      this.controller = controller;

      try {
        const response = await fetch(`/api/events?after=${this.lastId}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });

        if (!response.ok || response.body === null) {
          await this.sleep(1500);
          continue;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!this.stopped) {
          const { done, value } = await reader.read();

          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");

          buffer = frames.pop() ?? "";

          for (const frame of frames) {
            this.parseFrame(frame, onEvent);
          }
        }
      } catch {
        if (this.stopped) return;
      }

      await this.sleep(1500);
    }
  }

  private parseFrame(frame: string, onEvent: (event: StudioEvent) => void): void {
    let id: number | null = null;
    const dataLines: string[] = [];

    for (const line of frame.split("\n")) {
      if (line.startsWith(":") || line.trim() === "") continue;

      if (line.startsWith("id:")) {
        const parsed = Number.parseInt(line.slice(3).trim(), 10);

        if (Number.isFinite(parsed)) id = parsed;
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (id !== null) this.lastId = id;

    if (dataLines.length === 0) return;

    try {
      const event = JSON.parse(dataLines.join("\n")) as StudioEvent;

      onEvent(event);
    } catch {
      return;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
