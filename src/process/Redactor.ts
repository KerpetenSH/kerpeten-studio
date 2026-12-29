export class Redactor {
  private readonly secrets: string[];

  public constructor(secrets: readonly string[] = []) {
    const expanded = new Set<string>();

    for (const raw of secrets) {
      if (raw.length < 4) continue;

      expanded.add(raw);
      const jsonEscaped = JSON.stringify(raw).slice(1, -1);

      if (jsonEscaped !== raw) expanded.add(jsonEscaped);
    }

    this.secrets = [...expanded].sort((a, b) => b.length - a.length);
  }

  public redact(input: string): string {
    let output = input;

    for (const secret of this.secrets) {
      if (output.includes(secret)) {
        output = output.split(secret).join("[redacted]");
      }
    }

    output = output.replace(/(Authorization\s*:\s*Bearer\s+)[^\s"',}]+/gi, "$1[redacted]");
    output = output.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/g, "$1[redacted]");
    output = output.replace(/(https?:\/\/[^/\s:@]+:)[^@\s/]+@/gi, "$1[redacted]@");

    return output;
  }

  public withExtra(extra: readonly string[]): Redactor {
    return new Redactor([...this.secrets, ...extra]);
  }
}
