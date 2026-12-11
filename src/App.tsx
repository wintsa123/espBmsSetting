import Dropdown from "./Dropdown";
import WebCast from "./WebCast";
import WebNavigation from "./WebNavigation";
import { DeviceControls, type Control } from "./DeviceControls";
import { FormEvent, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { dashboardIcon, socBar } from "./vendor/dashboard-parts";
import { bindDashboardMotion, updateDashboardMotion } from "./vendor/dashboard-motion";
import { bindDashboardPages } from "./vendor/dashboard-swipe";
import ClientUpdateCards, { UpdateCard } from "./UpdateCards";
import { releaseUrl, updateUrl, type AppInfo, type UpdateSource } from "./update-source";
import VehicleImage from "./VehicleImage";
import { ThemeButton } from "./DashboardTheme";
import DashboardSheet from "./DashboardSheet";
import RideRecords from "./RideRecords";
import { useRideData } from "./ride-data";
import HomeDashboard from "./HomeDashboard";
import PanelScreenCard from "./PanelScreenCard";
import GpsRideCard from "./GpsRideCard";
import GpsTrackMap, { type TrackPoint, validGpsPoint } from "./GpsTrackMap";
import previewGroups from "./preview-controls.json";
import type { DeviceRequestOptions } from "./hotspot-control";

const CONTROL_SERVICE_UUID = "4f91e100-23b2-4ee7-9f9a-86d1093f0a01";
const CONTROL_TX_UUID = "4f91e100-23b2-4ee7-9f9a-86d1093f0a02";
const CONTROL_RX_UUID = "4f91e100-23b2-4ee7-9f9a-86d1093f0a03";

type Language = "zh" | "en";
type WebFeature = "cast" | "navigation";

const companionThemeColors = [
  "surface", "surface-container", "surface-container-high", "on-surface", "on-surface-variant",
  "primary", "on-primary", "primary-container", "on-primary-container", "outline", "outline-variant",
  "secondary-container", "on-secondary-container",
];

function featureFromLocation(): WebFeature | null {
  const { hash, pathname, search } = window.location;
  if (hash === "#navigation") return "navigation";
  if (hash === "#cast" || /^\/cast\/?$/.test(pathname) || new URLSearchParams(search).get("cast") === "1") return "cast";
  return null;
}

function companionTheme() {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const colors = Object.fromEntries(companionThemeColors.map(token => [token, styles.getPropertyValue(`--md-sys-color-${token}`).trim()]));
  for (const token of ["bg-page", "bg-surface", "bg-inset"]) colors[token] = styles.getPropertyValue(`--${token}`).trim();
  return { dark: root.dataset.theme === "dark", colors: JSON.stringify(colors) };
}
type Transport = "http" | "ble";
type NativeTransportPreference = { transport: Transport; address?: string };
const NATIVE_TRANSPORT_KEY = "bms-native-panel-transport";
const DEFAULT_WIFI_ORIGIN = "http://192.168.4.1";
const WIFI_RETRY_MS = 10000;

function readNativeTransportPreference(): NativeTransportPreference | undefined {
  try {
    const saved = JSON.parse(window.localStorage.getItem(NATIVE_TRANSPORT_KEY) || "null");
    if (saved?.transport === "ble" || saved?.transport === "http") {
      return { transport: saved.transport, address: typeof saved.address === "string" ? saved.address : undefined };
    }
  } catch { /* Storage may be unavailable in the WebView. */ }
}
type Tab = "overview" | "rides" | "device";
type DeviceSheet = "history" | "bms" | "controller";
type JsonRecord = Record<string, unknown>;

type Status = {
  gps_fix?: boolean;
  bms_temperatures_c?: (number | null)[];
  delta_cell_voltage_mv?: number | null;
  soc_percent?: number | null;
  current_deci_amps?: number | null;
  controller_power_w?: number | null;
  controller_rpm?: number | null;
  controller_online?: boolean;
  controller_gear?: number | null;
  controller_temp_c?: number | null;
  motor_temp_c?: number | null;
  version?: string;
  speed?: string;
  speed_unit?: string;
  bms?: string;
  wifi?: string;
  setup_ap_enabled?: boolean;
  ota?: string;
  local_battery_mv?: number | null;
  pack_voltage_mv?: number | null;
  bms_capacity_estimate_mah?: number | null;
  bms_capacity_estimate_state?: "ready" | "estimating" | "unsupported";
};

type NativeWifiCheck = {
  address: string;
  retryAt: number;
  status?: Status;
  request?: Promise<Status>;
};

type RidePeak = {
  pack_voltage_mv?: number | null;
  current_deci_amps?: number | null;
  delta_cell_voltage_mv?: number | null;
  soc_percent?: number | null;
  temperatures_c?: (number | null)[];
};

type RideRecord = {
  current?: boolean;
  max_current?: RidePeak;
  max_delta?: RidePeak;
};

type RideSession = { id: number; start_s: number; elapsed_s: number; samples: number; calibrated: boolean; truncated: boolean };

type RideRecordsResponse = { records?: RideRecord[] };

type Config = {
  brightness?: number;
  volume?: number;
  display_rotation?: string;
  speed_unit?: string;
  language?: Language;
  bms_mac?: string | null;
  bms_type?: "ant" | "jk" | "jbd" | "daly";
};

type BmsCandidate = {
  mac?: string;
  name?: string | null;
  rssi?: number;
};

type Localized = { zh: string; en: string };
type OnlineFirmware = {
  profile: string;
  name?: string;
  chip?: string;
  version?: string;
  url: string;
  size?: number;
  code?: string;
  note?: string;
};
type ManifestItem = {
  id: string;
  kind: "range" | "select" | "action" | "choice" | "upload" | "map";
  label: Localized;
  value?: string | number | null;
  min?: number;
  max?: number;
  step?: number;
  options?: { value: string; label: Localized }[];
  endpoint?: string;
  options_endpoint?: string;
  submit_endpoint?: string;
  submit_key?: string;
  code_header?: string;
  accept?: string;
};
type ManifestSection = { id: string; label: Localized; submit?: { endpoint: string; method: "POST" }; items: ManifestItem[] };
type SettingsManifest = { protocol_version: 1; sections: ManifestSection[] };

type BleState = {
  tx?: BluetoothRemoteGATTCharacteristic;
  rx?: BluetoothRemoteGATTCharacteristic;
  deviceName?: string;
};

type PendingBle = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
};

const I18N = {
  zh: {
    apPassword: "设置热点密码",
    appDownload: "下载 App",
    battery: "电池",
    bindBms: "绑定 BMS",
    bleControlUnavailable: "固件未开启蓝牙控制服务",
    bluetoothUnsupported: "当前浏览器不支持 Web Bluetooth",
    bms: "BMS",
    bmsCapacityEstimate: "电池真实容量估算",
    capacityEstimating: "估算中",
    capacityUnsupported: "仅支持 ANT",
    bmsType: "保护板类型",
    brightness: "亮度",
    volume: "音量",
    connectBle: "蓝牙",
    connectHttp: "热点 API",
    connected: "已连接",
    connecting: "连接中",
    currentRide: "本次开机",
    device: "设备",
    deviceAddress: "设备地址",
    delta: "压差",
    disabled: "关闭",
    disconnected: "已断开",
    downloading: "下载中",
    failed: "失败",
    firmware: "固件",
    firmwareCode: "固件验证码",
    firmwareDownloading: "固件下载中",
    firmwareFile: "固件文件",
    firmwareReady: "已选择",
    httpConnected: "热点 API 已连接",
    idle: "空闲",
    language: "语言",
    manualFirmware: "手动更新",
    manualFirmwareHint: "无需在线清单：选择本机 .bin 固件并输入四位验证码，直接推送到面板。",
    maxCurrent: "最大电流",
    maxDelta: "最大压差",
    network: "网络",
    noCandidates: "暂无候选设备",
    noFirmwareSelected: "尚未选择固件文件",
    noOnlineFirmware: "未查询到可用固件",
    noRideRecords: "暂无骑行峰值记录",
    offline: "离线",
    online: "在线",
    onlineFirmware: "在线固件",
    otaCodeMismatch: "固件验证码不匹配",
    otaFailed: "固件更新失败",
    otaHttpOnly: "OTA 需要先连接热点 API",
    otaInvalidCode: "请输入四位数字验证码",
    otaInvalidImage: "固件格式无效",
    otaPurpose: "选择应用固件并输入随固件生成的四位验证码。",
    otaRebooting: "校验通过，设备正在重启",
    otaSelectFile: "请选择固件文件",
    otaTooLarge: "固件超过 OTA 分区容量",
    otaUploading: "固件上传中，请勿断开连接",
    overview: "概览",
    queryFirmware: "查询可用固件",
    refresh: "刷新",
    rideRecord: "骑行记录",
    rideRecords: "骑行峰值记录",
    recentRides: "最近骑行",
    rideSessions: "骑行会话",
    elapsed: "时长",
    samples: "采样数",
    localRecord: "设备记录",
    noSessions: "暂无骑行会话",
    sessionUnavailable: "骑行历史未能读取，请连接设备后刷新",
    cast: "投屏",
    deviceTools: "设备工具",
    current: "电流",
    power: "功率",
    pushFirmware: "推送并更新",
    readyToReboot: "待重启",
    saved: "已保存",
    saveDevice: "保存设备",
    scanBms: "扫描 BMS",
    screenRotation: "屏幕方向",
    selectFirmware: "选择本地固件",
    setupAp: "设置热点",
    speed: "速度",
    speedUnit: "速度单位",
    update: "更新",
    updateAvailable: "有更新",
    uploadFirmware: "上传并更新",
    verifying: "校验中",
    wifi: "Wi-Fi",
  },
  en: {
    apPassword: "Setup AP password",
    appDownload: "Download app",
    battery: "Battery",
    bindBms: "Bind BMS",
    bleControlUnavailable: "Firmware BLE control service is not enabled",
    bluetoothUnsupported: "Web Bluetooth is not supported",
    bms: "BMS",
    bmsCapacityEstimate: "Estimated real battery capacity",
    capacityEstimating: "Estimating",
    capacityUnsupported: "ANT only",
    bmsType: "BMS type",
    brightness: "Brightness",
    volume: "Volume",
    connectBle: "Bluetooth",
    connectHttp: "Hotspot API",
    connected: "connected",
    connecting: "connecting",
    currentRide: "Current boot",
    device: "Device",
    deviceAddress: "Device address",
    delta: "Delta",
    disabled: "disabled",
    disconnected: "disconnected",
    downloading: "downloading",
    failed: "failed",
    firmware: "Firmware",
    firmwareCode: "Firmware code",
    firmwareDownloading: "Downloading firmware",
    firmwareFile: "Firmware file",
    firmwareReady: "Selected",
    httpConnected: "Hotspot API connected",
    idle: "idle",
    language: "Language",
    manualFirmware: "Manual update",
    manualFirmwareHint: "No online catalog needed: pick a local .bin and its four-digit code, then push it straight to the panel.",
    maxCurrent: "Max current",
    maxDelta: "Max delta",
    network: "Network",
    noCandidates: "No candidates",
    noFirmwareSelected: "No firmware file selected",
    noOnlineFirmware: "No firmware available",
    noRideRecords: "No ride peak records",
    offline: "offline",
    online: "online",
    onlineFirmware: "Online firmware",
    otaCodeMismatch: "Firmware code does not match",
    otaFailed: "Firmware update failed",
    otaHttpOnly: "Connect through the hotspot API before OTA",
    otaInvalidCode: "Enter the four-digit firmware code",
    otaInvalidImage: "Invalid firmware image",
    otaPurpose: "Select an app image and enter its generated four-digit code.",
    otaRebooting: "Verified; the device is restarting",
    otaSelectFile: "Select a firmware file",
    otaTooLarge: "Firmware exceeds the OTA partition size",
    otaUploading: "Uploading firmware; keep the connection open",
    overview: "Overview",
    queryFirmware: "Query firmware",
    refresh: "Refresh",
    rideRecord: "Ride record",
    rideRecords: "Ride peak records",
    recentRides: "Recent rides",
    rideSessions: "Ride sessions",
    elapsed: "Duration",
    samples: "Samples",
    localRecord: "Device record",
    noSessions: "No ride sessions yet",
    sessionUnavailable: "Ride history unavailable. Connect the device and refresh.",
    cast: "Cast",
    deviceTools: "Device tools",
    current: "Current",
    power: "Power",
    pushFirmware: "Push and update",
    readyToReboot: "ready to reboot",
    saved: "Saved",
    saveDevice: "Save device",
    scanBms: "Scan BMS",
    screenRotation: "Screen rotation",
    selectFirmware: "Choose local firmware",
    setupAp: "Setup AP",
    speed: "Speed",
    speedUnit: "Speed unit",
    update: "Update",
    updateAvailable: "update available",
    uploadFirmware: "Upload and update",
    verifying: "verifying",
    wifi: "Wi-Fi",
  },
} satisfies Record<Language, Record<string, string>>;

const STATE_LABELS: Record<string, keyof typeof I18N.zh> = {
  connected: "connected",
  connecting: "connecting",
  disabled: "disabled",
  downloading: "downloading",
  failed: "failed",
  idle: "idle",
  offline: "offline",
  online: "online",
  ready_to_reboot: "readyToReboot",
  setup_ap: "setupAp",
  setup_ap_only: "setupAp",
  station_connected: "connected",
  station_connecting: "connecting",
  update_available: "updateAvailable",
  verifying: "verifying",
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export default function App() {
  const native = window.BmsNative;
  const [webFeature, setWebFeature] = useState(featureFromLocation);
  const [deviceLanguage, setLanguage] = useState<Language>(() => featureFromLocation() && new URLSearchParams(window.location.search).get("lang") === "en" ? "en" : "zh");
  const featureHeading = useRef<HTMLHeadingElement>(null);
  const featureTrigger = useRef<HTMLElement | null>(null);
  const [webLanguage, setWebLanguage] = useState<Language>();
  const language = webLanguage ?? deviceLanguage;
  const zh = language === "zh";
  const openFeature = (page: WebFeature) => {
    featureTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.history.pushState({ ...window.history.state, dashboardFeature: page }, "", `#${page}`);
    setWebFeature(page);
  };
  const openCast = () => openFeature("cast");
  const openCompanion = (page: "music" | "navigation" | "settings") => {
    if (typeof native?.openCompanionThemed === "function") {
      const theme = companionTheme();
      native.openCompanionThemed(page, language, theme.dark, theme.colors);
    } else if (typeof native?.openCompanion === "function") {
      native.openCompanion(page, language);
    } else if (page === "navigation") {
      openFeature("navigation");
    } else {
      setMessage(zh ? "请使用新版 Android App 打开此功能" : "Open this feature in the updated Android app");
    }
  };
  const closeFeature = () => {
    if (window.history.state?.dashboardFeature === webFeature) {
      window.history.back();
    } else {
      const url = new URL(window.location.href);
      if (url.hash === "#cast" || url.hash === "#navigation") url.hash = "";
      if (webFeature === "cast") {
        if (/^\/cast\/?$/.test(url.pathname)) url.pathname = "/";
        if (url.searchParams.get("cast") === "1") {
          for (const key of ["cast", "host", "lang", "v", "key"]) url.searchParams.delete(key);
        }
      }
      window.history.replaceState(window.history.state, "", url);
      setWebFeature(featureFromLocation());
    }
  };

  useEffect(() => {
    const syncFeature = () => setWebFeature(featureFromLocation());
    window.addEventListener("popstate", syncFeature);
    window.addEventListener("hashchange", syncFeature);
    return () => {
      window.removeEventListener("popstate", syncFeature);
      window.removeEventListener("hashchange", syncFeature);
    };
  }, []);

  useEffect(() => {
    if (webFeature) featureHeading.current?.focus({ preventScroll: true });
    else if (featureTrigger.current?.isConnected) featureTrigger.current.focus({ preventScroll: true });
  }, [webFeature]);
  const [savedNativeTransport] = useState(() => native ? readNativeTransportPreference() : undefined);
  const preferredNativeTransport = useRef(savedNativeTransport?.transport);
  const pendingConnectionSettings = useRef(false);
  const nativeRecovery = useRef({ inFlight: false, retryAt: 0 });
  const [transport, setTransport] = useState<Transport>(() => savedNativeTransport?.transport ?? (native?.bleConnected() ? "ble" : "http"));
  const [tab, setTab] = useState<Tab>("overview");
  const [featureSearch, setFeatureSearch] = useState("");
  const featureQuery = featureSearch.trim().toLocaleLowerCase(language);
  const matchesFeature = (...labels: string[]) => !featureQuery || labels.some(label => label.toLocaleLowerCase(language).includes(featureQuery));
  const [homeEditing, setHomeEditing] = useState(false);
  const [deviceSheet, setDeviceSheet] = useState<DeviceSheet | null>(null);
  const [connectionTarget, setConnectionTarget] = useState<"bms" | "controller" | null>(null);
  const [remoteCards, setRemoteCards] = useState<Control[]>(import.meta.env.MODE === "preview" ? previewGroups.flatMap(group => group.controls) : []);
  const [focusControl, setFocusControl] = useState("");
  const openSetting = (id: string) => {
    setDeviceSheet(null);
    if (!id.startsWith("settings-") && id !== "language") { setFocusControl(id); setTab("rides"); return; }
    setTab("device");
    window.setTimeout(() => { const target = document.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(id)}"]`) || document.getElementById(id); target?.scrollIntoView({ block: "center", behavior: "smooth" }); target?.querySelector<HTMLElement>("input,select,button")?.focus({ preventScroll: true }); }, 100);
  };
  const [appInfo] = useState<AppInfo>(() => {
    try {
      const info = JSON.parse(window.BmsNative?.getAppInfo?.() || "{}");
      return { versionName: typeof info?.versionName === "string" ? info.versionName : undefined,
        versionCode: typeof info?.versionCode === "number" ? info.versionCode : undefined,
        applicationId: typeof info?.applicationId === "string" ? info.applicationId : undefined };
    } catch { return {}; }
  });
  const [nativeWifiAddress, setNativeWifiAddress] = useState(() => normalizeBaseUrl(savedNativeTransport?.address?.trim() || native?.getRememberedWifiHost?.() || ""));
  const [deviceAddress, setDeviceAddress] = useState(native && nativeWifiAddress !== DEFAULT_WIFI_ORIGIN ? nativeWifiAddress : "");
  const nativeWifi = useRef<NativeWifiCheck>({ address: nativeWifiAddress, retryAt: 0 });
  const [nativeWifiReachable, setNativeWifiReachable] = useState(false);
  const baseUrl = native ? nativeWifiAddress : normalizeBaseUrl(deviceAddress);
  const castParams = new URLSearchParams(webFeature === "cast" && window.location.search ? window.location.search : "v=1");
  const castOrigin = normalizeBaseUrl(castParams.get("host") || baseUrl);
  if (webFeature === "cast") {
    // The Android deep link takes a host, while browser requests take an origin.
    try { castParams.set("host", new URL(castOrigin).host); }
    catch { castParams.set("host", new URL(DEFAULT_WIFI_ORIGIN).host); }
    castParams.set("lang", language);
  }
  const [status, setStatus] = useState<Status>({});
  const hotspotStatusRevision = useRef(0);
  const localDeviceAddressSpace = useRef<{ origin: string; options: RequestInit } | undefined>(undefined);
  const [config, setConfig] = useState<Config>({
    language: "zh",
    display_rotation: "landscape",
    speed_unit: "km/h",
    bms_type: "ant",
  });
  const [manifest, setManifest] = useState<SettingsManifest>();
  const [settingsValues, setSettingsValues] = useState<Record<string, string>>({});
  const [choiceCandidates, setChoiceCandidates] = useState<Record<string, BmsCandidate[]>>({});
  const [candidates, setCandidates] = useState<BmsCandidate[]>([]);
  const [sessions, setSessions] = useState<RideSession[]>([]);
  const [historyAvailable, setHistoryAvailable] = useState(false);
  const [connections, setConnections] = useState<Record<Transport, boolean>>({ ble: false, http: false });
  const connected = connections[transport] && (!native || transport !== "http" || nativeWifiReachable);
  const [nativeBleConnected, setNativeBleConnected] = useState(() => native?.bleConnected() ?? false);
  const openInstrumentMarket = () => {
    const wifi = nativeWifi.current;
    const wifiSelected = transportRef.current === "http" && preferredNativeTransport.current !== "ble";
    const verifiedWifi = wifiSelected && connected && !pendingConnectionSettings.current && wifi.address === baseUrl && wifi.status;
    const host = verifiedWifi ? /^http:\/\/((?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?)$/.exec(wifi.address)?.[1] ?? "" : "";
    const theme = companionTheme();
    native?.openInstrumentMarket?.(host, language, theme.dark, theme.colors);
  };
  const rideData = useRideData(sessions, connected, transport === "http", `${transport}:${baseUrl}`, api);
  const phoneRef = useRef<HTMLDivElement>(null);
  const [clock, setClock] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => phoneRef.current ? bindDashboardMotion(phoneRef.current) : undefined, []);
  useEffect(() => phoneRef.current ? bindDashboardPages(phoneRef.current) : undefined, []);
  const [rideRecords, setRideRecords] = useState<RideRecord[]>([]);
  const [firmwareFile, setFirmwareFile] = useState<File>();
  const [firmwareCode, setFirmwareCode] = useState("");
  const [onlineFirmwares, setOnlineFirmwares] = useState<OnlineFirmware[]>([]);
  const [onlineFirmware, setOnlineFirmware] = useState<OnlineFirmware>();
  const [firmwareSource, setFirmwareSource] = useState<UpdateSource>("cf");
  const firmwareLoading = useRef(false);
  const [onlineLoading, setOnlineLoading] = useState(false);
  const [firmwareCheck, setFirmwareCheck] = useState<"idle" | "checked" | "error">("idle");
  const [firmwareCheckError, setFirmwareCheckError] = useState("");
  const [firmwareUploading, setFirmwareUploading] = useState(false);
  const firmwareInput = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [ble, setBle] = useState<BleState>({});
  const transportRef = useRef<Transport>(transport);
  const routeRevision = useRef(0);
  const bleRef = useRef<BleState>({});
  const bleQueue = useRef<Promise<unknown>>(Promise.resolve());
  const pendingBle = useRef(new Map<number, PendingBle>());
  const bleBuffer = useRef(new Uint8Array(0));
  const bleRequestId = useRef(0);

  const t = useMemo(() => {
    return (key: keyof typeof I18N.zh) => I18N[language][key] || I18N.zh[key] || key;
  }, [language]);

  useEffect(() => {
    document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  }, [language]);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 4000);
    return () => window.clearTimeout(timer);
  }, [message]);

  useEffect(() => {
    if (native || !connections.http || transport !== "ble" || webFeature === "cast") return;
    const timer = window.setInterval(async () => {
      if (document.hidden || busy) return;
      const revision = routeRevision.current;
      try { await httpApi("/api/status"); }
      catch { if (revision === routeRevision.current) setConnections(current => ({ ...current, http: false })); }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [connections.http, transport, baseUrl, busy, native, webFeature]);

  useEffect(() => {
    const pending = new Map<string, { resolve: (value: unknown) => void; reject: (reason: Error) => void; timer: number }>();
    window.__bmsNativeReply = (id, payload) => {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      window.clearTimeout(request.timer);
      try {
        const result = JSON.parse(payload);
        if (result.ok) request.resolve(result.body);
        else request.reject(new Error(result.error || "Device request failed"));
      } catch (error) { request.reject(error instanceof Error ? error : new Error(String(error))); }
    };
    window.bmsNativeRequest = (method, path, body, host) => new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = window.setTimeout(() => { pending.delete(id); reject(new Error("Device request timed out")); }, 15000);
      pending.set(id, { resolve, reject, timer });
      try { native!.request(id, method, path, body, host); }
      catch (error) { window.clearTimeout(timer); pending.delete(id); reject(error); }
    });
    return () => {
      for (const request of pending.values()) { window.clearTimeout(request.timer); request.reject(new Error("Page closed")); }
      delete window.__bmsNativeReply;
      delete window.bmsNativeRequest;
      delete window.bmsConnectionSettingsClosed;
    };
  }, [native]);

  useEffect(() => {
    if (!native) return;
    const updateNativeConnections = (foreground = false) => {
      if (document.hidden) return;
      const ready = native.bleConnected();
      setNativeBleConnected(ready);
      if (!ready) setConnections(current => current.ble ? { ...current, ble: false } : current);
      if (webFeature || busy || pendingConnectionSettings.current || !window.bmsNativeRequest) return;

      const next = preferredNativeTransport.current ?? (ready ? "ble" : "http");
      const wifi = nativeWifi.current;
      const recovery = nativeRecovery.current;
      const canRecover = next === "ble" ? ready : !!wifi.status && !wifi.request;
      if (canRecover && (next !== transportRef.current || !connections[next]) &&
          !recovery.inFlight && Date.now() >= recovery.retryAt) {
        recovery.inFlight = true;
        setCurrentTransport(next);
        void run("", async () => {
          try {
            await refresh(next === "http" ? wifi.status : undefined);
            await loadManifest();
          } catch {
            recovery.retryAt = Date.now() + 5000;
          } finally {
            recovery.inFlight = false;
          }
        });
        return;
      }

      // Probe only the panel API. Wi-Fi can be associated with a different network.
      // The active HTTP refresh owns routine checks while Wi-Fi is the business transport.
      const activeHttp = transportRef.current === "http" && connections.http && !!wifi.status;
      if (!recovery.inFlight && !wifi.request && (foreground || (!activeHttp && Date.now() >= wifi.retryAt))) {
        void requestNativeWifiStatus().catch(() => {});
      }
    };
    let active = true;
    const poll = () => updateNativeConnections();
    const onVisibility = () => updateNativeConnections(true);
    queueMicrotask(() => { if (active) poll(); });
    const timer = window.setInterval(poll, 1000);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [native, webFeature, busy, connections, baseUrl, nativeWifiReachable]);

  useEffect(() => {
    if (!connected || busy || webFeature === "cast") return;
    let refreshing = false;
    const timer = window.setInterval(async () => {
      if (refreshing || document.hidden || pendingConnectionSettings.current) return;
      refreshing = true;
      try { await refresh(); } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
      finally { refreshing = false; }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [connected, busy, baseUrl, transport, webFeature]);

  function setCurrentTransport(next: Transport) {
    if (transportRef.current !== next) routeRevision.current++;
    transportRef.current = next;
    setTransport(next);
  }

  function setCurrentBle(next: BleState) {
    bleRef.current = next;
    setBle(next);
  }

  async function run(label: string, work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
      setMessage(label);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function api(path: string, options: DeviceRequestOptions = {}): Promise<unknown> {
    if (options.transport && options.transport !== transportRef.current) {
      throw new Error("设备连接方式已切换");
    }
    if (native && window.bmsNativeRequest) {
      return window.bmsNativeRequest(options.method || "GET", path, String(options.body || ""), transportRef.current === "ble" ? "ble" : nativeWifi.current.address);
    }
    const currentBle = bleRef.current;
    if (transportRef.current === "ble" && currentBle.tx && currentBle.rx) {
      const reply = bleQueue.current.catch(() => {}).then(() => {
        if (transportRef.current !== "ble" || bleRef.current !== currentBle) throw new Error("蓝牙连接已切换");
        return bleApi(path, options);
      });
      bleQueue.current = reply;
      return reply;
    }
    if (options.transport === "ble") throw new Error("设备蓝牙未连接");
    return httpApi(path, options);
  }

  async function httpApi(path: string, options: DeviceRequestOptions = {}, origin = native ? nativeWifi.current.address : baseUrl): Promise<unknown> {
    if (native && window.bmsNativeRequest) return window.bmsNativeRequest(options.method || "GET", path, String(options.body || ""), origin);
    const { transport: _transport, retryLocalAddress, ...init } = options;
    const headers = new Headers(init.headers || {});
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");

    const response = await fetchLocalDevice(origin + path, {
      ...init,
      headers,
      mode: "cors",
      cache: "no-store",
    }, retryLocalAddress);
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return response.headers.get("content-type")?.includes("application/json") ? response.json() : response.text();
  }

  function requestNativeWifiStatus(): Promise<Status> {
    const wifi = nativeWifi.current;
    if (wifi.request) return wifi.request;
    wifi.request = httpApi("/api/status", {}, wifi.address).then(value => {
      const status = value as Status | null;
      if (typeof status?.version !== "string" || !status.version.trim() || typeof status.setup_ap_enabled !== "boolean") {
        throw new Error(zh ? "??????????? Wi-Fi ?????" : "Panel status unavailable. Check Wi-Fi and the panel address.");
      }
      wifi.status = status;
      if (nativeWifi.current === wifi) setNativeWifiReachable(true);
      return status;
    }).catch(error => {
      wifi.status = undefined;
      if (nativeWifi.current === wifi) {
        setNativeWifiReachable(false);
        setConnections(current => current.http ? { ...current, http: false } : current);
      }
      throw error;
    }).finally(() => {
      wifi.request = undefined;
      wifi.retryAt = Date.now() + (wifi.status ? 5000 : WIFI_RETRY_MS);
    });
    return wifi.request;
  }

  async function fetchLocalDevice(url: string, options: RequestInit, retry = true) {
    const addressSpaces = [{ targetAddressSpace: "local" }, { targetAddressSpace: "private" }, {}] as RequestInit[];
    const origin = new URL(url).origin;
    const lastAddressSpace = localDeviceAddressSpace.current;
    const attempts = retry ? addressSpaces : [lastAddressSpace?.origin === origin ? lastAddressSpace.options : addressSpaces[0]];
    let lastError: unknown;
    for (const extra of attempts) {
      try {
        const response = await fetch(url, { ...options, ...extra });
        if (response.ok) localDeviceAddressSpace.current = { origin, options: extra };
        return response;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }

  async function fetchPanelScreenFrame(origin: string, signal: AbortSignal): Promise<Blob> {
    const response = await fetchLocalDevice(`${origin}/api/screen`, {
      method: "GET",
      headers: { Accept: "image/jpeg" },
      mode: "cors",
      cache: "no-store",
      signal,
    }, false);
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    if (!response.headers.get("content-type")?.toLowerCase().includes("image/jpeg")) {
      throw new Error(zh ? "ESP32 未返回 JPEG 屏幕画面" : "ESP32 did not return a JPEG screen frame");
    }
    return response.blob();
  }

  async function bleApi(path: string, options: RequestInit = {}) {
    const currentBle = bleRef.current;
    if (!currentBle.tx) throw new Error("BLE not connected");
    if (pendingBle.current.size) throw new Error("蓝牙请求处理中，请稍后重试");
    const id = bleRequestId.current = (bleRequestId.current % 0xffffffff) + 1;
    const request = {
      v: 1,
      id,
      method: options.method || "GET",
      path,
      body: options.body ? JSON.parse(String(options.body)) : null,
    };
    bleBuffer.current = new Uint8Array(0);
    const promise = new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pendingBle.current.delete(id);
        bleBuffer.current = new Uint8Array(0);
        reject(new Error("蓝牙请求超时"));
      }, 10000);
      pendingBle.current.set(id, { resolve, reject, timer });
    });
    try {
      await writeBleText(currentBle.tx, JSON.stringify(request));
    } catch (error) {
      const pending = pendingBle.current.get(id);
      if (pending) {
        window.clearTimeout(pending.timer);
        pendingBle.current.delete(id);
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
    return promise;
  }

  async function writeBleText(tx: BluetoothRemoteGATTCharacteristic, text: string) {
    const bytes = encoder.encode(text);
    if (bytes.length > 512) throw new Error("蓝牙请求过大");
    // Browsers do not expose ATT MTU; 19 payload bytes also fit the default MTU 23.
    for (let offset = 0; offset < bytes.length; offset += 19) {
      const payload = bytes.slice(offset, offset + 19);
      const chunk = new Uint8Array(payload.length + 1);
      chunk[0] = (offset === 0 ? 1 : 0) | (offset + 19 >= bytes.length ? 2 : 0);
      chunk.set(payload, 1);
      if (tx.writeValueWithResponse) {
        await tx.writeValueWithResponse(chunk);
      } else if (tx.writeValue) {
        await tx.writeValue(chunk);
      } else {
        throw new Error("BLE write is not supported");
      }
    }
  }

  function onBleValue(event: Event) {
    const target = event.target as unknown as BluetoothRemoteGATTCharacteristic;
    if (!target.value) return;
    try {
      const chunk = new Uint8Array(target.value.buffer, target.value.byteOffset, target.value.byteLength);
      if (!chunk.length || (chunk[0] & 0xfc)) throw new Error("蓝牙响应分片无效");
      if (chunk[0] & 1) bleBuffer.current = new Uint8Array(0);
      else if (!bleBuffer.current.length) throw new Error("蓝牙响应缺少起始分片");
      const bytes = new Uint8Array(bleBuffer.current.length + chunk.length - 1);
      if (bytes.length > 8192) throw new Error("蓝牙响应过大");
      bytes.set(bleBuffer.current);
      bytes.set(chunk.subarray(1), bleBuffer.current.length);
      bleBuffer.current = bytes;
      if (chunk[0] & 2) {
        bleBuffer.current = new Uint8Array(0);
        resolveBleLine(decoder.decode(bytes));
      }
    } catch (error) {
      bleBuffer.current = new Uint8Array(0);
      for (const pending of pendingBle.current.values()) {
        window.clearTimeout(pending.timer);
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
      pendingBle.current.clear();
    }
  }

  function resolveBleLine(line: string) {
    const message = JSON.parse(line) as { id?: number; status?: number; body?: unknown };
    if (!Number.isInteger(message.id) || !Number.isInteger(message.status)) throw new Error("蓝牙响应格式无效");
    if (!message.id) return;
    const pending = pendingBle.current.get(message.id);
    if (!pending) return;
    window.clearTimeout(pending.timer);
    pendingBle.current.delete(message.id);
    if (message.status! < 200 || message.status! >= 300) {
      pending.reject(new Error(`BLE ${message.status}: ${String(message.body || "")}`));
      return;
    }
    pending.resolve(message.body);
  }

  function openConnectionSettings(kind: Transport) {
    const address = kind === "http" ? normalizeBaseUrl(deviceAddress) : nativeWifi.current.address;
    const connect = async () => {
      try {
        await (kind === "http" ? connectHttp(address) : connectBle());
      } finally {
        pendingConnectionSettings.current = false;
      }
    };
    if (native) {
      pendingConnectionSettings.current = true;
      preferredNativeTransport.current = kind;
      nativeRecovery.current.retryAt = 0;
      try {
        const preference: NativeTransportPreference = { transport: kind, address };
        window.localStorage.setItem(NATIVE_TRANSPORT_KEY, JSON.stringify(preference));
      } catch { /* The current page still remembers the choice. */ }
    }
    const alreadyAvailable = kind === "ble" ? native?.bleConnected()
      : nativeWifi.current.address === address && nativeWifiReachable;
    if (!native?.openConnectionSettings || alreadyAvailable) { void connect(); return; }
    window.bmsConnectionSettingsClosed = () => {
      delete window.bmsConnectionSettingsClosed;
      void connect();
    };
    native.openConnectionSettings(kind);
  }

  async function connectHttp(address: string) {
    await run("", async () => {
      if (native && address !== nativeWifi.current.address) {
        routeRevision.current++;
        nativeWifi.current = { address, retryAt: 0 };
        setNativeWifiAddress(address);
        setNativeWifiReachable(false);
        setConnections(current => ({ ...current, http: false }));
      }
      setCurrentTransport("http");
      await refresh();
      await loadManifest();
    });
  }

  async function connectBle() {
    await run("", async () => {
      if (native) {
        if (!native.bleConnected()) native.connectBle();
        const deadline = Date.now() + 20000;
        while (!native.bleConnected()) {
          await new Promise((resolve) => window.setTimeout(resolve, 250));
          const state = JSON.parse(native.getBleState?.() || "{}");
          if (state.error || state.state === "ERROR") throw new Error(state.error || t("disconnected"));
          if (Date.now() > deadline) throw new Error(zh ? "未找到面板蓝牙，请确认面板已开机后重试" : "Panel Bluetooth not found. Check the panel and retry.");
        }
        setCurrentTransport("ble");
        await loadManifest();
        await refresh();
        return;
      }
      if (!window.isSecureContext) throw new Error(language === "zh" ? "请通过 HTTPS 或 localhost 打开页面，再使用本机蓝牙" : "Open this page over HTTPS or localhost to use Bluetooth");
      if (!navigator.bluetooth) throw new Error(t("bluetoothUnsupported"));
      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: [CONTROL_SERVICE_UUID],
      });
      const server = await device.gatt?.connect();
      if (!server) throw new Error(t("disconnected"));
      let tx: BluetoothRemoteGATTCharacteristic;
      let rx: BluetoothRemoteGATTCharacteristic;
      try {
        const service = await server.getPrimaryService(CONTROL_SERVICE_UUID);
        tx = await service.getCharacteristic(CONTROL_TX_UUID);
        rx = await service.getCharacteristic(CONTROL_RX_UUID);
      } catch {
        throw new Error(t("bleControlUnavailable"));
      }
      await rx.startNotifications();
      rx.addEventListener("characteristicvaluechanged", onBleValue);
      device.addEventListener("gattserverdisconnected", () => {
        for (const request of pendingBle.current.values()) { window.clearTimeout(request.timer); request.reject(new Error(t("disconnected"))); }
        pendingBle.current.clear();
        bleBuffer.current = new Uint8Array();
        setConnections(current => ({ ...current, ble: false }));
        if (transportRef.current === "ble") setStatus({});
        setCurrentBle({});
      });
      setCurrentBle({ tx, rx, deviceName: device.name || device.id });
      setCurrentTransport("ble");
      await loadManifest();
      await refresh();
    });
  }

  function updateHotspotState(enabled?: boolean) {
    if (transportRef.current !== transport) return;
    hotspotStatusRevision.current += 1;
    setStatus(current => ({ ...current, setup_ap_enabled: enabled }));
  }

  async function refresh(knownWifiStatus?: Status) {
    const link = transportRef.current;
    const revision = routeRevision.current;
    const hotspotRevision = hotspotStatusRevision.current;
    let data: Status;
    try {
      data = link === "http" && native
        ? knownWifiStatus ?? await requestNativeWifiStatus()
        : (await api("/api/status")) as Status;
    } catch (error) {
      if (revision !== routeRevision.current) return;
      setConnections(current => ({ ...current, [link]: false }));
      setStatus({});
      setSessions([]);
      setRideRecords([]);
      setHistoryAvailable(false);
      throw error;
    }
    if (revision !== routeRevision.current) return;
    setStatus(current => hotspotRevision === hotspotStatusRevision.current
      ? data : { ...data, setup_ap_enabled: current.setup_ap_enabled });
    setConnections(current => ({ ...current, [link]: true }));
    try {
      const history = (await api("/api/history/sessions")) as { ready?: boolean; sessions?: RideSession[] };
      if (revision !== routeRevision.current) return;
      setSessions(Array.isArray(history.sessions) ? [...history.sessions].sort((a, b) => b.id - a.id) : []);
      setHistoryAvailable(history.ready === true);
    } catch {
      if (revision !== routeRevision.current) return;
      setSessions([]);
      setHistoryAvailable(false);
    }
    if (link === "ble") { setRideRecords([]); return; }
    try {
      const history = (await httpApi("/api/bms/ride-records")) as RideRecordsResponse;
      if (revision === routeRevision.current) setRideRecords(Array.isArray(history.records) ? history.records : []);
    } catch {
      if (revision === routeRevision.current) setRideRecords([]);
    }
  }

  async function loadConfig() {
    const data = (await api("/api/config")) as Config;
    setConfig({
      brightness: data.brightness ?? 80,
      volume: data.volume ?? 60,
      display_rotation: data.display_rotation ?? "landscape",
      speed_unit: data.speed_unit ?? "km/h",
      language: data.language ?? "zh",
      bms_mac: data.bms_mac ?? "",
      bms_type: data.bms_type ?? "ant",
    });
    setLanguage(data.language === "en" ? "en" : "zh");
  }

  async function loadManifest() {
    setManifest(undefined);
    setSettingsValues({});
    try {
      const data = (await api("/api/settings/manifest")) as SettingsManifest;
      if (data.protocol_version !== 1 || !Array.isArray(data.sections) || !data.sections.every(validSection)) {
        throw new Error("固件不支持动态设置，请升级");
      }
      const values: Record<string, string> = {};
      for (const item of data.sections.flatMap((section) => section.items)) {
        if (typeof item.value === "string" || typeof item.value === "number") values[item.id] = String(item.value);
      }
      setManifest(data);
      setSettingsValues(values);
      const languageItem = data.sections.flatMap((section) => section.items).find((item) => item.id === "language");
      setLanguage(languageItem?.value === "en" ? "en" : "zh");
    } catch (error) {
      setMessage(error instanceof Error && error.message !== "404 Not Found" ? error.message : "固件不支持动态设置，请升级");
    }
  }

  async function loadBmsCandidates() {
    const data = (await api("/api/bms/candidates")) as { candidates?: BmsCandidate[] };
    setCandidates(Array.isArray(data.candidates) ? data.candidates : []);
  }

  async function post(path: string, body?: JsonRecord) {
    await api(path, { method: "POST", body: body ? JSON.stringify(body) : "" });
  }

  const submitApPassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget)) as { password?: string };
    void run(t("saved"), async () => {
      if (!/^[0-9]{8}$/.test(body.password || "")) throw new Error(language === "zh" ? "密码必须为 8 位数字" : "Password must contain 8 digits");
      await post("/api/ap-password", body);
    });
  };

  const submitDevice = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget)) as JsonRecord;
    void run(t("saved"), async () => {
      await post("/api/config", body);
      await loadConfig();
      await refresh();
    });
  };

  const submitSection = (section: ManifestSection, event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!section.submit) return;
    void run(t("saved"), async () => {
      await post(section.submit!.endpoint, Object.fromEntries(new FormData(event.currentTarget)) as JsonRecord);
      await loadManifest();
      await refresh();
    });
  };

  const runAction = (item: ManifestItem) => {
    if (!item.endpoint) return;
    void run(item.label[language], async () => { await post(item.endpoint!); await loadManifest(); });
  };

  const submitChoice = (item: ManifestItem) => {
    if (!item.submit_endpoint || !item.submit_key) return;
    void run(t("saved"), async () => {
      await post(item.submit_endpoint!, { [item.submit_key!]: settingsValues[item.id] || "" });
      await loadManifest();
    });
  };

  const loadChoices = (item: ManifestItem) => {
    if (!item.options_endpoint) return;
    void run(item.label[language], async () => {
      const data = (await api(item.options_endpoint!)) as { candidates?: BmsCandidate[] };
      setChoiceCandidates(current => ({ ...current, [item.id]: Array.isArray(data.candidates) ? data.candidates : [] }));
    });
  };

  /* 面板清单里声明了上传项就沿用它的端点和请求头；没有（或清单读取失败）时回落到固件自带的
     /api/ota + X-Firmware-Code，保证手动更新入口始终可用，不依赖设备动态设置。 */
  const firmwareUpload = useMemo(() => {
    const item = manifest?.sections.flatMap((section) => section.items)
      .find((candidate) => candidate.kind === "upload" && typeof candidate.endpoint === "string" && candidate.endpoint.startsWith("/api/"));
    return {
      endpoint: item?.endpoint || "/api/ota",
      codeHeader: item?.code_header || "X-Firmware-Code",
      accept: item?.accept || ".bin,application/octet-stream",
      label: item?.label?.[language] || t("pushFirmware"),
    };
  }, [manifest, language, t]);

  const submitFirmware = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (transportRef.current !== "http") {
      setMessage(t("otaHttpOnly"));
      return;
    }
    if (!firmwareFile) {
      setMessage(t("otaSelectFile"));
      return;
    }
    if (!/^[0-9]{4}$/.test(firmwareCode)) {
      setMessage(t("otaInvalidCode"));
      return;
    }

    setFirmwareUploading(true);
    setBusy(true);
    setMessage(t("otaUploading"));
    void (async () => {
      try {
        const response = await fetch(normalizeBaseUrl(baseUrl) + firmwareUpload.endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            [firmwareUpload.codeHeader]: firmwareCode,
          },
          body: firmwareFile,
          mode: "cors",
          cache: "no-store",
          targetAddressSpace: "local",
        } as RequestInit);
        setMessage(response.ok ? t("otaRebooting") : otaError(response.status, t));
      } catch {
        setMessage(t("otaFailed"));
      } finally {
        setFirmwareUploading(false);
        setBusy(false);
      }
    })();
  };

  async function loadOnlineFirmwares() {
    if (firmwareLoading.current) return;
    firmwareLoading.current = true;
    setOnlineLoading(true);
    setFirmwareCheckError("");
    setOnlineFirmwares([]);
    setOnlineFirmware(undefined);
    setFirmwareFile(undefined); setFirmwareCode("");
    try {
      const response = await fetch(updateUrl("firmware/firmware.json", firmwareSource), { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { firmwares?: OnlineFirmware[] };
      if (!Array.isArray(data.firmwares)) throw new Error(language === "zh" ? "无效的固件更新清单" : "Invalid firmware manifest");
      setFirmwareCheck("checked");
      setOnlineFirmwares(data.firmwares.map(item => {
        if (!item || typeof item.profile !== "string" || !item.profile || typeof item.url !== "string" || !item.url) throw new Error(language === "zh" ? "无效的固件条目" : "Invalid firmware release");
        return { ...item, url: releaseUrl(item.url, response.url) };
      }));
      if (!Array.isArray(data.firmwares) || data.firmwares.length === 0) setMessage(t("noOnlineFirmware"));
    } catch (error) {
      setFirmwareCheck("error");
      setFirmwareCheckError(error instanceof Error ? error.message : String(error));
    } finally {
      firmwareLoading.current = false;
      setOnlineLoading(false);
    }
  }

  async function pickOnlineFirmware(profile: string) {
    const selected = onlineFirmwares.find((item) => item.profile === profile);
    if (!selected) return;
    setBusy(true);
    try {
      setMessage(t("firmwareDownloading"));
      const response = await fetch(selected.url, { cache: "no-store", signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      setFirmwareFile(new File([blob], `${selected.profile}.bin`, { type: "application/octet-stream" }));
      setFirmwareCode(selected.code || "");
      setOnlineFirmware(selected);
      setMessage(language === "zh" ? "固件已下载，请连接面板并确认验证码后刷写" : "Firmware downloaded. Connect the panel and confirm the code before flashing.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (phoneRef.current) updateDashboardMotion(phoneRef.current, tab, { busy });
  });

  const battery = formatMillivolts(status.pack_voltage_mv ?? status.local_battery_mv);

  const soc = typeof status.soc_percent === "number" && Number.isFinite(status.soc_percent) ? Math.max(0, Math.min(100, status.soc_percent)) : null;
  const navigationTitle = zh ? "实时导航" : "Navigation";
  const musicTitle = zh ? "音乐与歌词" : "Music & lyrics";
  const featureTitle = webFeature === "cast" ? t("cast") : navigationTitle;
  const castMatches = matchesFeature(t("cast"), "投屏", "Cast", "投屏到仪表", "Cast to the display");
  const navigationMatches = matchesFeature(navigationTitle, "实时导航", "Navigation", "骑行路线与转向提示", "Cycling routes and turn guidance");
  const musicMatches = native && matchesFeature(musicTitle, "音乐与歌词", "Music & lyrics", "同步歌曲与歌词", "Sync music and lyrics");
  const instrumentMatches = typeof native?.openInstrumentMarket === "function" && matchesFeature("仪表主题", "Instrument themes", "仪表市场", "Instrument market");
  const hasMatchingShortcut = Boolean(castMatches || navigationMatches || musicMatches || instrumentMatches);

  return (
    <div className={`stage ${native ? "native-app" : "web-preview"}`}>
    <div className={`phone has-tabveil${homeEditing ? " home-editing" : ""}${webFeature ? " feature-open" : ""}`} id="phone" ref={phoneRef}>
      {!native && <>
        <div className="preview-statusbar" aria-label={language === "zh" ? "手机预览状态栏" : "Phone preview status bar"}>
          <span className="tnum">{clock.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}</span>
          <span aria-hidden="true"><svg viewBox="0 0 20 16" fill="currentColor"><path d="M1 15V11h3v4zm5 0V8h3v7zm5 0V5h3v10zm5 0V1h3v14z"/></svg><svg viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M1 5q9-8 18 0M4 8q6-5 12 0M7 11q3-3 6 0"/><circle cx="10" cy="14" r="1" fill="currentColor" stroke="none"/></svg><svg viewBox="0 0 24 14" fill="none" stroke="currentColor"><rect x="1" y="1" width="19" height="12" rx="3"/><path d="M22 5v4"/><rect x="3" y="3" width="15" height="8" rx="1" fill="currentColor" stroke="none"/></svg></span>
        </div>
        <div className="preview-camera" aria-hidden="true" />
        <div className="preview-home-indicator" aria-hidden="true" />
      </>}
      <header className="topbar" id="topbar" inert={!!webFeature}>
        <div className="topbar-controls">
          <span className="app-title">两轮智控</span>
          <span className="spacer" />
          <button className="iconbtn" type="button" disabled={busy} aria-label={t("refresh")} onClick={() => void run(t("refresh"), async () => { await refresh(); await loadManifest(); })}>
            {busy ? <span className="loading-ring" aria-hidden="true" /> : <DashboardIcon name="refresh" size={22} />}
          </button>
          {tab === "overview" && <button className="iconbtn" type="button" aria-label={language === "zh" ? "编辑首页" : "Edit home"} onClick={() => setHomeEditing(true)}><DashboardIcon name="edit" size={22} /></button>}
          <ThemeButton language={language} />
        </div>
        <div className="topbar-page-title" role="heading" aria-level={1} aria-hidden="true">{tab === "rides" ? (language === "zh" ? "功能" : "Features") : tab === "device" ? (language === "zh" ? "设置" : "Settings") : (language === "zh" ? "爱车" : "Vehicle")}</div>
      </header>
      <div className="loadbar" id="loadbar" aria-hidden="true" />
      <div className="scroll" id="scroll" inert={!!webFeature}>
      <section className={tab === "overview" ? "panel page active" : "panel page"}>
        <HomeDashboard language={language} active={tab === "overview"} editing={homeEditing} onEditingChange={setHomeEditing} cards={[
          { id: "vehicle", title: language === "zh" ? "爱车状态" : "Vehicle status", width: 4, height: 3, initial: true, content: <article className="card hero-card">
          <div className="hero-top" role="status">{(["ble", "http"] as const).map(link => {
            const label = link === "ble" ? (language === "zh" ? "蓝牙" : "Bluetooth") : "Wi-Fi";
            const linkConnected = native ? (link === "ble" ? nativeBleConnected : nativeWifiReachable) : connections[link];
            const description = `${language === "zh" ? "手机与 ESP32" : "Phone to ESP32"} · ${label} · ${t(linkConnected ? "connected" : "disconnected")}`;
            return <span key={link} className={`chip${linkConnected ? " accent" : ""}`} aria-label={description} title={description}><DashboardIcon name={link === "ble" ? "bt" : "wifi"} size={14} /><i className="dot" />{label}</span>;
          })}</div>
          <div className="hero-stage">
            <div className="bignum left"><b className="tnum"><span data-num={soc ?? ""} data-key="soc">{soc ?? "—"}</span><i>%</i></b></div>
            <VehicleImage language={language} />
            <div className="bignum right volt"><b className="tnum vnum"><span data-num={battery === "--" ? "" : battery.replace(/ V$/, "")} data-key="voltage">{battery.replace(/ V$/, "")}</span><i>V</i></b></div>
          </div>
          <div role="progressbar" aria-label={t("battery")} aria-valuenow={soc ?? undefined} aria-valuemin={0} aria-valuemax={100} dangerouslySetInnerHTML={{ __html: socBar(soc ?? 0, "var(--md-sys-color-primary)", false, true) }} />
          <div className="hero-meta"><span>{t("firmware")} {status.version || "—"}</span><i className="sep" /><span>{t("bms")} {formatState(status.bms, t)}</span></div>
        </article> },
          { id: "panel-screen", title: language === "zh" ? "设备屏幕" : "Panel screen", width: 4, height: 3, initial: true, content: <PanelScreenCard language={language} origin={native ? nativeWifi.current.address : baseUrl} request={(path, options, origin) => httpApi(path, options, origin)} fetchFrame={fetchPanelScreenFrame} /> },
          { id: "bms", title: language === "zh" ? "保护板" : "BMS", initial: true, content: <button className="card home-shortcut quiet" onClick={() => { if (connected && status.bms === "connected") setDeviceSheet("bms"); else setConnectionTarget("bms"); }}><DashboardIcon name="bolt" /><strong>{language === "zh" ? "保护板" : "BMS"}</strong><small>{formatState(status.bms, t)}</small></button> },
          { id: "controller", title: language === "zh" ? "控制器" : "Controller", initial: true, content: <button className="card home-shortcut quiet" onClick={() => { if (connected && status.controller_online === true) setDeviceSheet("controller"); else setConnectionTarget("controller"); }}><DashboardIcon name="gauge" /><strong>{language === "zh" ? "控制器" : "Controller"}</strong><small>{status.controller_online == null ? "—" : t(status.controller_online ? "connected" : "disconnected")}</small></button> },
          { id: "gps", title: t("recentRides"), width: 4, height: 3, initial: true, content: <GpsRideCard key={`${transport}:${baseUrl}`} language={language} connected={connected} data={rideData} onHistory={() => setDeviceSheet("history")} /> },
          ...[
            ["speed", t("speed"), `${status.speed ?? "—"} ${status.speed_unit || "km/h"}`],
            ["voltage", t("battery"), battery], ["current", t("current"), formatDeciAmps(status.current_deci_amps)],
            ["power", t("power"), status.controller_power_w == null ? "—" : `${status.controller_power_w} W`],
            ["soc", "SOC", `${soc ?? "—"}%`], ["capacity", t("bmsCapacityEstimate"), formatBmsCapacityEstimate(status, t)],
          ].map(([id, title, value]) => ({ id, title, content: <div className="card home-shortcut quiet"><Metric label={title} value={value} /></div> })),
          ...remoteCards.map(control => ({ id: control.id === "ant_channel" ? "ant-config" : control.id === "bluebabe_code" ? "bluebabe-config" : `${control.configKey || control.binding ? "setting" : "control"}:${control.id}`, title: control[language], height: 2, content: <button className="card home-shortcut quiet" onClick={() => { setFocusControl(control.id); setTab("rides"); }}><DashboardIcon name="gear" /><strong>{control[language]}</strong><small>{language === "zh" ? "打开功能控制" : "Open control"}</small></button> })),

          { id: "history", title: language === "zh" ? "行驶历史" : "Ride history", content: <button className="card home-shortcut quiet" onClick={() => setDeviceSheet("history")}><DashboardIcon name="route" /><strong>{language === "zh" ? "行驶历史" : "Ride history"}</strong></button> },
          { id: "settings-update-title", title: language === "zh" ? "更新管理" : "Updates", content: <button className="card home-shortcut quiet" onClick={() => openSetting("settings-update-title")}><DashboardIcon name="gear" /><strong>{language === "zh" ? "更新管理" : "Updates"}</strong></button> },
          ...(native ? [{ id: "companion-music", title: musicTitle, content: <button className="card home-shortcut quiet" onClick={() => openCompanion("music")}><span aria-hidden="true" className="companion-symbol">♪</span><strong>{musicTitle}</strong><small>{zh ? "手机同步到设备" : "Sync to display"}</small></button> }] : []),
          { id: "companion-navigation", title: navigationTitle, content: <button className="card home-shortcut quiet" onClick={() => openCompanion("navigation")}><DashboardIcon name="route" /><strong>{navigationTitle}</strong><small>{zh ? (native ? "本地导航 · 天地图" : "骑行路线与转向提示") : (native ? "Local guidance · Tianditu" : "Cycling route and guidance")}</small></button> },
          { id: "cast", title: t("cast"), initial: true, content: <button className="card home-shortcut quiet" onClick={openCast}><DashboardIcon name="gauge" /><strong>{t("cast")}</strong></button> },
        ]} />
      </section>

      <section className={tab === "rides" ? "panel page active" : "panel page"} aria-label={language === "zh" ? "功能" : "Features"}>
        <div className="feature-search-panel">
          <label htmlFor="feature-search">{zh ? "搜索车辆功能" : "Search vehicle controls"}</label>
          <input id="feature-search" type="search" value={featureSearch} onChange={event => setFeatureSearch(event.target.value)} placeholder={zh ? "搜索设置或功能" : "Search settings or controls"} autoComplete="off" />
          {featureSearch && <button type="button" className="btn text" onClick={() => setFeatureSearch("")}>{zh ? "清除" : "Clear"}</button>}
        </div>
        <DeviceControls key={`${transport}:${baseUrl}`} language={language} connected={connected} request={api} onBusy={setBusy} onCatalog={setRemoteCards} focusId={tab === "rides" ? focusControl : ""} searchQuery={featureSearch} hasSearchMatch={hasMatchingShortcut} onNotify={setMessage} http={transport === "http"} status={status} onHotspotState={updateHotspotState} connectionTarget={connectionTarget} onConnectionClose={() => setConnectionTarget(null)} onConnectionSaved={refresh}>
          {hasMatchingShortcut && <div className="vehicle-setting-cards">
            {castMatches && <VehicleSettingCard id="cast" icon={<DashboardIcon name="gauge" />} title={t("cast")} description={zh ? "投屏到仪表" : "Cast to the display"} onClick={openCast} />}
            {navigationMatches && <VehicleSettingCard id="navigation" icon={<DashboardIcon name="route" />} title={navigationTitle} description={zh ? "骑行路线与转向提示" : "Cycling routes and turn guidance"} onClick={() => openCompanion("navigation")} />}
            {musicMatches && <VehicleSettingCard id="music" icon={<span aria-hidden="true" className="companion-symbol">♪</span>} title={musicTitle} description={zh ? "同步歌曲与歌词" : "Sync music and lyrics"} onClick={() => openCompanion("music")} />}
            {instrumentMatches && <VehicleSettingCard id="instrument-market" icon={<DashboardIcon name="gauge" />} title={zh ? "仪表主题" : "Instrument themes"} description={zh ? "浏览并应用仪表主题" : "Browse and apply themes"} onClick={openInstrumentMarket} />}
          </div>}
        </DeviceControls>
      </section>

      <section className={tab === "device" ? "panel page active" : "panel page"} aria-label={language === "zh" ? "设置" : "Settings"}>
        <section className="card stack" aria-labelledby="settings-connection-title">
          <div className="card-head"><DashboardIcon name="link" /><h2 className="card-title" id="settings-connection-title">{language === "zh" ? "连接 ESP32 面板" : "Connect to ESP32"}</h2></div>
          <p className="card-sub">{native?.openConnectionSettings ? (zh ? "在系统设置连接面板后返回 App。" : "Connect the panel in system settings and return to the app.") : (zh ? "先在系统中连接面板热点，再点 Wi-Fi 连接。" : "Join the panel hotspot in system settings, then connect over Wi-Fi.")}</p>
          <form className="stack" onSubmit={event => { event.preventDefault(); openConnectionSettings("http"); }}>
            <div className="button-row"><button type="submit" className="btn tonal" disabled={busy}>{language === "zh" ? "连接 Wi-Fi 设备" : "Connect over Wi-Fi"}</button><button type="button" className="btn tonal" disabled={busy} onClick={() => openConnectionSettings("ble")}>{language === "zh" ? "连接面板蓝牙" : "Connect panel Bluetooth"}</button></div>
            <details className="web-feature-options">
              <summary>{zh ? "自定义局域网地址" : "Custom LAN address"}</summary>
              <label>{t("deviceAddress")}<input type="url" value={deviceAddress} disabled={busy} placeholder="http://192.168.4.1" onChange={event => {
                setDeviceAddress(event.target.value);
                if (!native && normalizeBaseUrl(event.target.value) !== baseUrl) {
                  routeRevision.current++;
                  if (connections.http) {
                    setConnections(current => ({ ...current, http: false }));
                    if (transport === "http") { setStatus({}); setManifest(undefined); setSessions([]); setRideRecords([]); setHistoryAvailable(false); }
                  }
                }
              }} /></label>
            </details>
          </form>
        </section>
        {native && <section className="card stack settings-detail" aria-labelledby="settings-companion-title">
          <div className="card-head"><DashboardIcon name="gear" size={20} /><h2 className="card-title" id="settings-companion-title">{zh ? "同步与地图设置" : "Sync & map settings"}</h2></div>
          <button type="button" className="btn tonal" onClick={() => openCompanion("settings")}>{zh ? "打开设置" : "Open settings"}</button>
        </section>}
        {!native && <section className="card stack" id="language"><h2 className="card-title">{zh ? "网页语言" : "Page language"}</h2><Dropdown label={zh ? "网页语言" : "Page language"} value={language} options={[{ value: "zh", label: "中文" }, { value: "en", label: "English" }]} onChange={value => setWebLanguage(value === "en" ? "en" : "zh")} /></section>}
        {native?.exportDiagnosticLogs && <section className="card stack settings-detail" aria-labelledby="settings-diagnostics-title">
          <div className="card-head"><DashboardIcon name="download" size={20} /><h2 className="card-title" id="settings-diagnostics-title">{zh ? "诊断日志" : "Diagnostic logs"}</h2></div>
          <p className="card-sub">{zh ? "导出 App 日志、版本和面板连接状态。" : "Export app logs, versions, and panel connection status."}</p>
          <button type="button" className="btn tonal" onClick={() => native.exportDiagnosticLogs?.(JSON.stringify({
            web: __WEB_VERSION__, firmware: status.version, transport, connected, hotspot: status.setup_ap_enabled,
          }), language)}>{zh ? "导出日志" : "Export logs"}</button>
        </section>}
        <section className="card stack settings-detail update-card" aria-labelledby="settings-update-title">
          <div className="card-head"><span className="muted"><DashboardIcon name="download" size={20} /></span><h2 className="card-title" id="settings-update-title">{language === "zh" ? "更新" : "Updates"}</h2></div>
        <ClientUpdateCards language={language} appInfo={appInfo} />
        <UpdateCard badge="OTA" source={firmwareSource} onSourceChange={value => { setFirmwareSource(value); setOnlineFirmwares([]); setOnlineFirmware(undefined); setFirmwareFile(undefined); setFirmwareCode(""); setFirmwareCheck("idle"); setFirmwareCheckError(""); }} language={language} title={language === "zh" ? "固件更新" : "Firmware update"} version={`${language === "zh" ? "当前面板" : "Current panel"} ${status.version || "—"}`} checking={onlineLoading || busy} onCheck={() => void loadOnlineFirmwares()} status={onlineLoading ? (language === "zh" ? "正在检查…" : "Checking…") : firmwareCheck === "error" ? (language === "zh" ? "检查失败，请重试或切换链路" : "Failed; retry or switch source") : firmwareCheck === "checked" ? (language === "zh" ? `找到 ${onlineFirmwares.length} 款固件` : `${onlineFirmwares.length} releases found`) : (language === "zh" ? "尚未检查" : "Not checked")}
          subpage={{
            title: t("manualFirmware"),
            actionLabel: t("manualFirmware"),
            children: (
              <form className="stack device-forms update-details" onSubmit={submitFirmware}>
                <p className="card-sub">{t("manualFirmwareHint")}</p>
                <button className="btn tonal" type="button" disabled={busy || transport !== "http"} onClick={() => firmwareInput.current?.click()}>{t("selectFirmware")}</button>
                <input ref={firmwareInput} type="file" accept={firmwareUpload.accept} aria-label={t("selectFirmware")} hidden onChange={(event) => { setFirmwareFile(event.target.files?.[0]); setFirmwareCode(""); setOnlineFirmware(undefined); }} />
                <p className="card-sub">{firmwareFile ? `${t("firmwareReady")} · ${firmwareFile.name} · ${(firmwareFile.size / 1024).toFixed(0)} KB` : t("noFirmwareSelected")}</p>
                <label><span>{t("firmwareCode")}</span><input value={firmwareCode} inputMode="numeric" autoComplete="one-time-code" minLength={4} maxLength={4} pattern="[0-9]{4}" disabled={busy} onChange={(event) => setFirmwareCode(event.target.value.replace(/\D/g, "").slice(0, 4))} /></label>
                <button className="btn" type="submit" disabled={busy || transport !== "http" || !firmwareFile || !/^[0-9]{4}$/.test(firmwareCode)}>{firmwareUpload.label}</button>
                {firmwareUploading && <div className="update-progress" role="progressbar" aria-label={t("otaUploading")}><i /></div>}
                {transport !== "http" && <p className="empty">{t("otaHttpOnly")}</p>}
              </form>
            ),
          }}>
        {firmwareCheckError && <p className="empty" role="status">{firmwareCheckError}</p>}
        <div className="stack">
          <h2>{t("onlineFirmware")}</h2>
          <Dropdown label={t("onlineFirmware")} value={onlineFirmware?.profile || ""} disabled={busy || onlineFirmwares.length === 0}
            onChange={value => { setOnlineFirmware(onlineFirmwares.find(item => item.profile === value)); setFirmwareFile(undefined); setFirmwareCode(""); }}
            options={[{ value: "", label: onlineFirmwares.length === 0 ? t("noOnlineFirmware") : "—" }, ...onlineFirmwares.map(item => ({ value: item.profile, label: `${item.name || item.profile}${item.version ? ` v${item.version}` : ""}${item.chip ? ` [${item.chip}]` : ""}` }))]} />
          <button className="btn tonal" type="button" disabled={busy || !onlineFirmware} onClick={() => onlineFirmware && void pickOnlineFirmware(onlineFirmware.profile)}>{language === "zh" ? "下载所选固件" : "Download selected firmware"}</button>
          {onlineFirmware && firmwareFile && <p className="card-sub">{language === "zh" ? "已准备" : "Ready"} · {firmwareFile.name} · {(firmwareFile.size / 1024).toFixed(0)} KB</p>}
          <p className="card-sub">{language === "zh" ? "选择匹配硬件的固件后下载；下载完成后才能更新。" : "Download firmware matching your hardware; the update button unlocks when the download finishes."}</p>
        </div>
        <form className="stack" onSubmit={submitFirmware}>
          <label><span>{t("firmwareCode")}</span><input value={firmwareCode} inputMode="numeric" autoComplete="one-time-code" minLength={4} maxLength={4} pattern="[0-9]{4}" disabled={busy} onChange={(event) => setFirmwareCode(event.target.value.replace(/\D/g, "").slice(0, 4))} /></label>
          <button className="btn" type="submit" disabled={busy || transport !== "http" || !firmwareFile || !onlineFirmware || !/^[0-9]{4}$/.test(firmwareCode)}>{t("update")}</button>
          {firmwareUploading && <div className="update-progress" role="progressbar" aria-label={t("otaUploading")}><i /></div>}
          {transport !== "http" && <p className="empty">{t("otaHttpOnly")}</p>}
        </form>
        </UpdateCard>
        </section>
      </section>

      </div>

      <nav className="tabbar" id="tabbar" aria-label="main" inert={!!webFeature}>
        <span className="tab-ind" aria-hidden="true" />
        <TabButton active={tab === "overview"} label={language === "zh" ? "爱车" : "Vehicle"} icon="speed" tab="overview" onClick={() => setTab("overview")} />
        <TabButton active={tab === "rides"} label={language === "zh" ? "功能" : "Features"} icon="route" tab="rides" onClick={() => setTab("rides")} />
        <TabButton active={tab === "device"} label={language === "zh" ? "设置" : "Settings"} icon="gear" tab="device" onClick={() => setTab("device")} />
      </nav>
      <RideRecords open={deviceSheet === "history"} onClose={() => setDeviceSheet(null)} language={language} connected={connected} data={rideData} load={api} />
      <DashboardSheet page open={deviceSheet !== null && deviceSheet !== "history"} title={deviceSheet === "bms" ? (language === "zh" ? "保护板" : "BMS") : deviceSheet === "controller" ? (language === "zh" ? "控制器" : "Controller") : (language === "zh" ? "行驶历史" : "Ride history")} closeLabel={language === "zh" ? "返回" : "Back"} onClose={() => setDeviceSheet(null)}>
        <div className="device-forms">
        {deviceSheet === "bms" && <section className="card stack"><h2>{language === "zh" ? "保护板状态" : "BMS status"}</h2><div className="grid2"><Metric label={t("bms")} value={formatState(status.bms, t)} /><Metric label="SOC" value={`${soc ?? "—"}%`} /><Metric label={t("battery")} value={battery} /><Metric label={t("current")} value={formatDeciAmps(status.current_deci_amps)} /><Metric label={language === "zh" ? "电芯压差" : "Cell delta"} value={status.delta_cell_voltage_mv == null ? "—" : `${status.delta_cell_voltage_mv} mV`} /><Metric label={t("bmsCapacityEstimate")} value={formatBmsCapacityEstimate(status, t)} /></div><button className="btn tonal" onClick={() => openSetting("bms_type")}>{language === "zh" ? "保护板配置与绑定" : "BMS settings and binding"}</button></section>}
        {deviceSheet === "controller" && <section className="card stack"><h2>{language === "zh" ? "控制器状态" : "Controller status"}</h2><div className="grid2"><Metric label={language === "zh" ? "连接" : "Connection"} value={status.controller_online == null ? "—" : t(status.controller_online ? "connected" : "disconnected")} /><Metric label={t("power")} value={status.controller_power_w == null ? "—" : `${status.controller_power_w} W`} /><Metric label={language === "zh" ? "转速" : "RPM"} value={status.controller_rpm == null ? "—" : `${status.controller_rpm} rpm`} /><Metric label={language === "zh" ? "控制器温度" : "Controller temperature"} value={status.controller_temp_c == null ? "—" : `${status.controller_temp_c} °C`} /><Metric label={language === "zh" ? "电机温度" : "Motor temperature"} value={status.motor_temp_c == null ? "—" : `${status.motor_temp_c} °C`} /></div><button className="btn tonal" onClick={() => openSetting("controller_type")}>{language === "zh" ? "控制器配置与绑定" : "Controller settings and binding"}</button></section>}
        </div>
      </DashboardSheet>
      {webFeature && <main className="feature-page" aria-labelledby="feature-title" onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        closeFeature();
      }}>
        <header className="feature-page-header">
          <button className="iconbtn" type="button" data-feature-back aria-label={zh ? "返回" : "Back"} onClick={closeFeature}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m14.5 6.5-5.5 5.5 5.5 5.5" /></svg></button>
          <h1 id="feature-title" tabIndex={-1} ref={featureHeading}>{featureTitle}</h1>
        </header>
        <div className="feature-page-content">
          {webFeature === "cast" && <WebCast zh={zh} applicationId={appInfo.applicationId} origin={castOrigin} request={(path, options) => httpApi(path, options, castOrigin)} appLink={`fuckingbms://cast/v1?${castParams}`} />}
          {webFeature === "navigation" && <WebNavigation zh={zh} origin={baseUrl} request={httpApi} />}
        </div>
      </main>}
      {message && <div className="toast show" role="status">{message}</div>}
    </div>
    </div>
  );
}

function VehicleSettingCard({ id, icon, title, description, onClick }: { id: string; icon: ReactNode; title: string; description: string; onClick: () => void }) {
  return <button className="vehicle-setting-card quiet" type="button" data-vehicle-shortcut={id} onClick={onClick}>
    {icon}<span><strong>{title}</strong><small>{description}</small></span>
  </button>;
}

function SessionList({ sessions, language, t, available }: { sessions: RideSession[]; language: Language; t: (key: keyof typeof I18N.zh) => string; available: boolean }) {
  if (!available) return <p className="empty">{t("sessionUnavailable")}</p>;
  if (!sessions.length) return <p className="empty">{t("noSessions")}</p>;
  return <div className="ride-records">{sessions.map((session) => <article className="ride-record" key={session.id}>
    <strong>{session.calibrated && session.start_s > 0 ? new Date(session.start_s * 1000).toLocaleString(language === "zh" ? "zh-CN" : "en-US") : `${t("localRecord")} #${session.id}`}</strong>
    <div className="grid2"><Metric label={t("elapsed")} value={`${Math.floor(session.elapsed_s / 60)}m ${session.elapsed_s % 60}s`} /><Metric label={t("samples")} value={String(session.samples)} /></div>
  </article>)}</div>;
}

function otaError(status: number, t: (key: keyof typeof I18N.zh) => string) {
  if (status === 403) return t("otaCodeMismatch");
  if (status === 413) return t("otaTooLarge");
  if (status === 422) return t("otaInvalidImage");
  return t("otaFailed");
}

function Metric({ label, value }: { label: string; value: string }) {
  const number = value.match(/^(-?\d+(?:\.\d+)?)(.*)$/);
  return <div className="stat"><span className="k">{label}</span><span className="v tnum">
    {number ? <><span data-num={number[1]} data-key={`metric-${label}`}>{number[1]}</span><small>{number[2]}</small></> : value || "--"}
  </span></div>;
}

function RideRecordList({ records, t }: { records: RideRecord[]; t: (key: keyof typeof I18N.zh) => string }) {
  return (
    <section className="ride-records">
      <h2>{t("rideRecords")}</h2>
      {records.length === 0 ? <p className="empty">{t("noRideRecords")}</p> : records.map((record, index) => (
        <article className="ride-record" key={`${record.current ? "current" : "history"}-${index}`}>
          <strong>{record.current ? t("currentRide") : `${t("rideRecord")} ${index + 1}`}</strong>
          <RidePeakSummary label={t("maxCurrent")} peak={record.max_current} deltaLabel={t("delta")} />
          <RidePeakSummary label={t("maxDelta")} peak={record.max_delta} deltaLabel={t("delta")} />
        </article>
      ))}
    </section>
  );
}

function RidePeakSummary({ label, peak, deltaLabel }: { label: string; peak?: RidePeak; deltaLabel: string }) {
  const temperatures = peak?.temperatures_c
    ?.filter((value): value is number => Number.isFinite(value))
    .map((value) => `${value}C`)
    .join("/") || "--";
  const delta = Number.isFinite(peak?.delta_cell_voltage_mv) ? `${peak!.delta_cell_voltage_mv} mV` : "--";
  const soc = Number.isFinite(peak?.soc_percent) ? `${peak!.soc_percent}%` : "--";
  return <p className="ride-peak"><strong>{label}</strong><span>{formatMillivolts(peak?.pack_voltage_mv)} | {formatDeciAmps(peak?.current_deci_amps)} | {deltaLabel} {delta} | {soc} | T {temperatures}</span></p>;
}

function CandidateList({ candidates, emptyLabel, onPick }: { candidates: BmsCandidate[]; emptyLabel: string; onPick: (mac: string) => void }) {
  if (candidates.length === 0) return <p className="empty">{emptyLabel}</p>;
  return (
    <div className="candidate-list">
      {candidates.map((candidate) => (
        <button key={candidate.mac} className="candidate" type="button" onClick={() => candidate.mac && onPick(candidate.mac)}>
          <span>
            <strong>{candidate.name || "Ant BMS"}</strong>
            <small>{candidate.mac || "--"}</small>
          </span>
          <small>{Number.isFinite(candidate.rssi) ? `${candidate.rssi} dBm` : ""}</small>
        </button>
      ))}
    </div>
  );
}


function TrackPreview({ load, language, disabled }: { load: () => Promise<{ points?: TrackPoint[] }>; language: Language; disabled: boolean }) {
  const [points, setPoints] = useState<TrackPoint[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  return <div className="stack"><button type="button" disabled={loading || disabled} onClick={async () => {
    setLoading(true);
    try { const data = await load(); const valid = (data.points || []).filter(validGpsPoint); setPoints(valid); setMessage(valid.length ? "" : language === "zh" ? "暂无 GPS 轨迹" : "No GPS track yet"); }
    catch (error) { setMessage(String(error)); } finally { setLoading(false); }
  }}>{language === "zh" ? "读取 GPS 轨迹" : "Load GPS track"}</button><GpsTrackMap points={points} language={language} /><p className="empty" role="status">{message}</p></div>;
}

function ManifestControl({ item, language, busy, value, candidates, onValue, onAction, onLoadChoices, onSubmitChoice, loadTrack }: {
  item: ManifestItem; language: Language; busy: boolean; value: string; candidates: BmsCandidate[];
  loadTrack?: () => Promise<{ points?: TrackPoint[] }>;
  onValue: (value: string) => void; onAction: () => void; onLoadChoices: () => void; onSubmitChoice: () => void;
}) {
  if (item.kind === "map") return loadTrack ? <TrackPreview load={loadTrack} language={language} disabled={busy} /> : null;
  if (item.kind === "range") return <label><span>{item.label[language]}: {value}</span><input name={item.id} type="range" min={item.min} max={item.max} step={item.step} value={value} onChange={(event) => onValue(event.target.value)} /></label>;
  if (item.kind === "select") return <div className="connection-field"><span>{item.label[language]}</span><Dropdown label={item.label[language]} value={value} disabled={busy} onChange={onValue} options={item.options?.map(option => ({ value: option.value, label: option.label[language] })) ?? []} /></div>;
  if (item.kind === "action") return <button type="button" disabled={busy} onClick={onAction}>{item.label[language]}</button>;
  if (item.kind === "choice") return <><label><span>{item.label[language]}</span><input value={value} onChange={(event) => onValue(event.target.value)} /></label><div className="button-row"><button type="button" disabled={busy || !item.options_endpoint} onClick={onLoadChoices}>{language === "zh" ? "刷新列表" : "Refresh list"}</button><button className="secondary" type="button" disabled={busy || !value} onClick={onSubmitChoice}>{language === "zh" ? "绑定" : "Bind"}</button></div><CandidateList candidates={candidates} emptyLabel={language === "zh" ? "暂无候选设备" : "No devices found"} onPick={onValue} /></>;
  return null;
}

function validSection(section: unknown): section is ManifestSection {
  if (!section || typeof section !== "object") return false;
  const value = section as Partial<ManifestSection>;
  return typeof value.id === "string" && !!value.label && typeof value.label.zh === "string" && typeof value.label.en === "string" && Array.isArray(value.items) && value.items.every((item) => {
    if (!item || typeof item !== "object") return false;
    const candidate = item as Partial<ManifestItem>;
    return typeof candidate.id === "string" && ["range", "select", "action", "choice", "upload", "map"].includes(String(candidate.kind)) && !!candidate.label && typeof candidate.label.zh === "string" && typeof candidate.label.en === "string";
  });
}

function DashboardIcon({ name, size = 24 }: { name: string; size?: number }) {
  return <span className="dashboard-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: dashboardIcon(name, size) }} />;
}

function TabButton({ active, icon, label, tab, onClick }: { active: boolean; icon: string; label: string; tab: Tab; onClick: () => void }) {
  return (
    <button className={active ? "tab sel" : "tab"} data-tab={tab} aria-label={label} aria-current={active ? "page" : undefined} type="button" onClick={onClick}>
      <span className="pill"><DashboardIcon name={icon} size={22} /></span><span className="tab-label">{label}</span>
    </button>
  );
}

function normalizeBaseUrl(value: string) {
  const address = value.trim() || DEFAULT_WIFI_ORIGIN;
  return (/^\d+(?:\.\d+){3}(?::\d+)?\/?$/.test(address) ? `http://${address}` : address).replace(/\/$/, "");
}

function formatMillivolts(value: number | null | undefined) {
  return Number.isFinite(value) ? `${((value as number) / 1000).toFixed(2)} V` : "--";
}

function formatDeciAmps(value: number | null | undefined) {
  return Number.isFinite(value) ? `${((value as number) / 10).toFixed(1)} A` : "--";
}

function formatBmsCapacityEstimate(status: Status, t: (key: keyof typeof I18N.zh) => string) {
  if (status.bms_capacity_estimate_state === "ready" && Number.isFinite(status.bms_capacity_estimate_mah)) {
    return `${((status.bms_capacity_estimate_mah as number) / 1000).toFixed(1)} Ah`;
  }
  if (!status.bms_capacity_estimate_state) return "--";
  return status.bms_capacity_estimate_state === "unsupported" ? t("capacityUnsupported") : t("capacityEstimating");
}

function formatState(value: unknown, t: (key: keyof typeof I18N.zh) => string) {
  const raw = String(value || "");
  const key = STATE_LABELS[raw];
  return key ? t(key) : raw || "--";
}

function parseMaybeJson(value: string) {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return value;
  return JSON.parse(trimmed);
}
