export type DeviceRequestOptions = RequestInit & {
  transport?: "http" | "ble";
  retryLocalAddress?: boolean;
};

type HotspotResult =
  | { kind: "not-sent" }
  | { kind: "confirmed"; enabled: boolean }
  | { kind: "unconfirmed"; acknowledged: boolean; enabled?: boolean };

export async function toggleHotspot(
  request: (path: string, options?: DeviceRequestOptions) => Promise<unknown>,
  transport: NonNullable<DeviceRequestOptions["transport"]>,
): Promise<HotspotResult> {
  async function readState() {
    const status = await request("/api/status", { transport }) as { setup_ap_enabled?: unknown } | null;
    return typeof status?.setup_ap_enabled === "boolean" ? status.setup_ap_enabled : undefined;
  }

  const before = await readState().catch(() => undefined);
  if (before === undefined) return { kind: "not-sent" };

  const acknowledged = await request("/api/controls", {
    method: "POST",
    body: JSON.stringify({ action: "wifi" }),
    transport,
    retryLocalAddress: false,
  }).then(() => true, () => false);

  // 204 只表示动作入队。固件启动失败时可能先报告开启再回退。
  let matches = 0;
  let enabled: boolean | undefined;
  for (const delay of [350, 750, 400]) {
    await new Promise(resolve => setTimeout(resolve, delay));
    enabled = await readState().catch(() => undefined);
    if (enabled === undefined) break;
    matches = enabled !== before ? matches + 1 : 0;
    if (matches === 2) return { kind: "confirmed", enabled };
  }
  return { kind: "unconfirmed", acknowledged, enabled: enabled === before ? enabled : undefined };
}
