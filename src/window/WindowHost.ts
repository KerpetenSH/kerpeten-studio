export interface WindowOptions {
  readonly url: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly iconPath: string | null;
  readonly origin: string;
  readonly offscreen?: boolean;
  readonly developerExtras?: boolean;
}

export class WindowUnsupportedError extends Error {
  public constructor(message: string) {
    super(message);
  }
}

export interface WindowHost {
  open(options: WindowOptions): never;
}
