import { createDecipheriv, createECDH, createPublicKey, type ECDH, hkdfSync, randomBytes, randomUUID, verify } from "node:crypto";
import { PUSH_URL } from "./app";

/** What the fake push service in e2e/run.ts got. */
export interface Received {
  headers: Record<string, string>;
  /** Base64. */
  body: string;
}

/** A browser that can get notifications: what it gives the server, and the private key to read them with. */
export class Device {
  readonly endpoint: string;
  private readonly key: ECDH = createECDH("prime256v1");
  private readonly secret = randomBytes(16);

  /** `kind` is how the push service answers: see e2e/run.ts. */
  constructor(kind: "ok" | "gone" | "redirect" | "broken" | "slow" = "ok") {
    this.endpoint = `${PUSH_URL}/${kind}/${randomUUID()}`;
    this.key.generateKeys();
  }

  /** As PushSubscription.toJSON() gives it. */
  get subscription() {
    return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: this.key.getPublicKey("base64url"), auth: this.secret.toString("base64url") } };
  }

  async received(): Promise<Received[]> {
    return (await fetch(this.endpoint)).json();
  }

  /** The messages it got, oldest first, once there are this many. */
  async messages(count = 1): Promise<{ title: string; body: string; url: string; tag: string }[]> {
    const deadline = Date.now() + 10_000;
    let list = await this.received();
    while (list.length < count && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      list = await this.received();
    }
    if (list.length < count) throw new Error(`Only ${list.length} of ${count} messages came: ${JSON.stringify(list.map((m) => this.read(m)))}`);
    return list.map((m) => this.read(m));
  }

  /** Decrypt a message as RFC 8291 and 8188 describe it. Not with the library that encrypts them, so that they check each other. */
  read({ body }: Received) {
    const data = Buffer.from(body, "base64");
    const salt = data.subarray(0, 16);
    const sender = data.subarray(21, 21 + data[20]);
    const hkdf = (secret: Buffer, salt: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync("sha256", secret, salt, info, length));
    const secret = hkdf(this.key.computeSecret(sender), this.secret, Buffer.concat([Buffer.from("WebPush: info\0"), this.key.getPublicKey(), sender]), 32);
    const key = hkdf(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
    const nonce = hkdf(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
    const cipher = data.subarray(21 + data[20]);
    const decipher = createDecipheriv("aes-128-gcm", key, nonce);
    decipher.setAuthTag(cipher.subarray(-16));
    const plain = Buffer.concat([decipher.update(cipher.subarray(0, -16)), decipher.final()]);
    // A 2 marks the end of the last record, and zeros may follow it.
    return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
  }
}

/** The claims in the Authorization header, if they're signed with this public key. */
export function vapidClaims(authorization: string, publicKey: string) {
  const [, token, k] = /^vapid t=([^,]+), ?k=(.+)$/.exec(authorization) ?? [];
  const [head, claims, signature] = token.split(".");
  const point = Buffer.from(publicKey, "base64url");
  const jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const valid = k === publicKey && verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  return valid ? JSON.parse(Buffer.from(claims, "base64url").toString()) : null;
}
