// Bentuk data sesuai respons backend Express (routes/*.js). Field opsional = bisa null di DB.

export type DvrStatus = 'online' | 'offline' | 'unknown' | null;
export type Protocol = 'auto' | 'isapi' | 'psia' | 'onvif';

export interface User {
  id: number;
  username: string;
  full_name: string;
  email?: string | null;
  role: string;
  is_active?: number;
  last_login?: string | null;
}

export interface Permissions {
  role: string;
  canManageDvr: boolean;
  canManageUsers: boolean;
  canManageLocations: boolean;
  accessAllLocations?: boolean;
}

export interface Dvr {
  id: number;
  name: string;
  ip_address: string;
  port: number;
  username: string;
  location?: string | null;
  location_id?: number | null;
  channel_count: number;
  installed_cameras?: number | null;
  status: DvrStatus;
  model?: string | null;
  serial_number?: string | null;
  firmware_version?: string | null;
  /** Alasan cek terakhir gagal; null kalau cek terakhir berhasil. */
  last_error?: string | null;
  protocol?: Protocol | null;
  onvif_port?: number | null;
  rtsp_port?: number | null;
  notes?: string | null;
  last_check?: string | null;
  device_time?: string | null;
  time_diff_seconds?: number | null;
  recording_start_at?: string | null;
  recording_end_at?: string | null;
  retention_days?: number | null;
  retention_checked_at?: string | null;
  region_id?: number | null;
  region_name?: string | null;
  location_name?: string | null;
  camera_count?: number;
  online_cameras?: number;
}

export interface Disk {
  dvr_id: number;
  hdd_no: number;
  capacity_mb: number;
  free_space_mb: number;
  status: string;
  updated_at?: string;
}

export interface Camera {
  id?: number;
  dvr_id?: number;
  channel_no: number;
  name: string;
  status: 'online' | 'offline' | string;
  is_installed: number;
  is_lobby?: number;
  lobby_order?: number;
  thumbnail_path?: string | null;
  last_thumbnail_at?: string | null;
  location?: string | null;
  recording_start_at?: string | null;
  recording_end_at?: string | null;
  retention_days?: number | null;
  retention_checked_at?: string | null;
}

export interface RecordingCalendarCamera {
  channel_no: number;
  name?: string | null;
  recording_start_at?: string | null;
  recording_end_at?: string | null;
  retention_days?: number | null;
  /** Tanggal (1..31) yang punya rekaman. */
  days: number[];
  error: string | null;
}

export interface RecordingCalendar {
  /** YYYY-MM */
  month: string;
  days_in_month: number;
  /** Tanggal terakhir yang dicek (hari ini untuk bulan berjalan, 0 untuk bulan depan). */
  last_checkable_day: number;
  /** dailyDistribution = kalender bawaan DVR; search = dicek per hari (fallback). */
  source: 'dailyDistribution' | 'search';
  cameras: RecordingCalendarCamera[];
}

export interface GalleryCamera extends Camera {
  dvr_id: number;
  dvr_name: string;
  dvr_location?: string | null;
  dvr_ip?: string;
  dvr_status: DvrStatus;
  dvr_device_time?: string | null;
  dvr_time_diff_seconds?: number | null;
  region_id?: number | null;
  region_name?: string | null;
  location_name?: string | null;
}

export interface Region {
  id: number;
  name: string;
}

export interface Location {
  id: number;
  name: string;
  address?: string | null;
  region_name?: string | null;
}

export interface Role {
  id: number;
  key: string;
  name: string;
  description?: string | null;
  is_system?: number | boolean;
  can_manage_dvr?: number | boolean;
  can_manage_users?: number | boolean;
  can_manage_locations?: number | boolean;
  access_all_locations_default?: number | boolean;
  region_names?: string[];
  location_scope?: string | null;
}

export interface ActivityLog {
  id: number;
  created_at: string;
  username?: string | null;
  action: string;
  detail?: string | null;
}

export interface Stats {
  total: number;
  online: number;
  offline: number;
  totalCameras: number;
  onlineCameras: number;
  offlineCamerasOnOnlineDVR: number;
  offlineCamerasOnOfflineDVR: number;
  totalOfflineCameras: number;
  totalUsers: number;
  recentLogs: ActivityLog[];
  offlineDvrDetails: Array<{
    id: number;
    name: string;
    ip_address: string;
    port: number;
    location?: string | null;
    last_check?: string | null;
    notes?: string | null;
    region_name: string;
    location_name: string;
    total_cameras: number;
    hdd_errors: number;
  }>;
  offlineCameraDetails: Array<{
    dvr_id: number;
    dvr_name: string;
    dvr_location?: string | null;
    dvr_status: DvrStatus;
    channel_no: number;
    cam_name: string;
    downtime_log_id?: number | null;
    went_offline_at?: string | null;
    note?: string | null;
  }>;
  problemHddDetails: Array<{
    dvr_id: number;
    dvr_name: string;
    dvr_location?: string | null;
    hdd_no: number;
    capacity_mb: number;
    free_space_mb: number;
    status: string;
    updated_at?: string | null;
  }>;
}

export interface BandwidthDay {
  day: string;
  bytes_in: number;
  bytes_out: number;
  total_bytes: number;
  requests_count: number;
}

export interface JobStatus {
  isRunning: boolean;
  total: number;
  completed: number;
  online?: number;
  offline?: number;
  success?: number;
  failed?: number;
}

export interface DowntimeLog {
  id: number;
  dvr_name: string;
  dvr_location?: string | null;
  channel_no: number;
  cam_name: string;
  went_offline_at: string;
  came_online_at?: string | null;
  note?: string | null;
}

export interface QnapEntry {
  name: string;
  size?: number;
  modifiedAt?: string;
}

// ---------- Layar TV lobby (/lobby) ----------
export type LobbyStatus = 'ok' | 'warning' | 'critical';

export interface LobbySummary {
  status: LobbyStatus;
  cameras: { online: number; total: number };
  dvrs: { id: number; name: string; status: 'ok' | 'warning' | 'offline'; camerasOnline: number; camerasTotal: number }[];
  hddIssues: { dvr: string; slot: number; status: string }[];
  bandwidthMbps: number;
  updatedAt: string;
  lastError: string | null;
  /** Umur data (detik) menurut jam server saat respons dikirim. */
  ageSec: number;
}

export interface LobbyConfig {
  rotation: { summarySec: number; camerasSec: number };
  streamBaseUrl: string;
  cameras: { id: number; name: string; src: string }[];
}
