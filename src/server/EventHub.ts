import type { StudioEvent } from "../shared/types/api.ts";

interface StoredEvent {
  readonly id: number;
  readonly event: StudioEvent;
}

interface Subscriber {
  readonly send: (chunk: string) => void;
  readonly close: () => void;
}

export class EventHub {
  private static readonly MAX_HISTORY = 1000;

  private nextId = 0;

  private readonly history: StoredEvent[] = [];

  private readonly subscribers = new Set<Subscriber>();

  private readonly keepAliveTimer: ReturnType<typeof setInterval>;

  public constructor() {
    this.keepAliveTimer = setInterval(() => {
      this.broadcastRaw(": keep-alive\n\n");
    }, 15_000);
    this.keepAliveTimer.unref();
  }

  public emit(event: StudioEvent): void {
    this.nextId += 1;
    const id = this.nextId;

    this.history.push({ id, event });

    if (this.history.length > EventHub.MAX_HISTORY) {
      this.history.shift();
    }

    const payload = `id: ${id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

    this.broadcastRaw(payload);
  }

  public createStreamResponse(afterId: number, headers: Record<string, string>): Response {
    const encoder = new TextEncoder();
    let subscriber: Subscriber | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const send = (chunk: string): void => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            if (subscriber !== null) this.subscribers.delete(subscriber);
          }
        };

        const close = (): void => {
          if (subscriber !== null) this.subscribers.delete(subscriber);

          try {
            controller.close();
          } catch {
            return;
          }
        };

        subscriber = { send, close };
        this.subscribers.add(subscriber);

        if (afterId > 0) {
          const oldest = this.history[0]?.id ?? this.nextId + 1;

          if (afterId < oldest - 1) {
            send(`id: ${this.nextId}\nevent: resync\ndata: ${JSON.stringify({ type: "resync" })}\n\n`);
          } else {
            for (const entry of this.history) {
              if (entry.id > afterId) {
                send(`id: ${entry.id}\nevent: ${entry.event.type}\ndata: ${JSON.stringify(entry.event)}\n\n`);
              }
            }
          }
        } else {
          send(`: connected ${this.nextId}\n\n`);
        }
      },
      cancel: () => {
        if (subscriber !== null) this.subscribers.delete(subscriber);
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  }

  public closeAll(): void {
    clearInterval(this.keepAliveTimer);

    for (const sub of [...this.subscribers]) sub.close();

    this.subscribers.clear();
  }

  private broadcastRaw(chunk: string): void {
    for (const sub of [...this.subscribers]) {
      sub.send(chunk);
    }
  }
}
