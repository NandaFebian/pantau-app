import {
  Activity,
  CameraOff,
  FileText,
  Grid2x2,
  KeyRound,
  LayoutDashboard,
  MapPin,
  MonitorPlay,
  MonitorSmartphone,
  DoorOpen,
  ScrollText,
  Server,
  ShieldCheck,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { Permissions } from '@/lib/types';

export interface NavItem {
  to: string;
  label: string;
  title: string;
  icon: LucideIcon;
  allow?: (p: Permissions) => boolean;
  /** Link ke aplikasi lain: dibuka di tab baru, bukan route di app ini. */
  external?: boolean;
}
export interface NavSection {
  label: string;
  items: NavItem[];
}

export const NAV: NavSection[] = [
  { label: 'Ringkasan', items: [{ to: '/', label: 'Dashboard', title: 'Dashboard', icon: LayoutDashboard }] },
  {
    label: 'Kamera',
    items: [
      { to: '/dvr', label: 'Tabel DVR', title: 'Tabel DVR', icon: Server },
      { to: '/gallery', label: 'Galeri Kamera', title: 'Galeri Kamera', icon: Grid2x2 },
      { to: '/live', label: 'Live View', title: 'Live View CCTV', icon: MonitorPlay },
      { to: '/layout', label: 'Layout CCTV (PDF)', title: 'Layout CCTV — QNAP', icon: FileText },
    ],
  },
  {
    label: 'Manajemen',
    items: [
      { to: '/users', label: 'User', title: 'Manajemen User', icon: Users, allow: (p) => p.canManageUsers },
      { to: '/access', label: 'Hak Akses', title: 'Hak Akses', icon: KeyRound, allow: (p) => p.canManageUsers },
      { to: '/locations', label: 'Lokasi', title: 'Kelola Lokasi', icon: MapPin, allow: (p) => p.canManageLocations },
      { to: '/roles', label: 'Role', title: 'Kelola Role', icon: ShieldCheck, allow: (p) => p.canManageUsers },
    ],
  },
  {
    label: 'Laporan',
    items: [
      { to: '/logs', label: 'Log Aktivitas', title: 'Log Aktivitas', icon: ScrollText },
      { to: '/downtime', label: 'Log Kamera Mati', title: 'Log Kamera Mati', icon: CameraOff },
    ],
  },
  {
    label: 'Alat',
    items: [
      { to: '/acs', label: 'Access Control', title: 'Access Control', icon: DoorOpen, allow: (p) => p.role === 'superadmin' },
      {
        to: 'https://192.168.170.22:443/',
        label: 'MeshCentral',
        title: 'MeshCentral',
        icon: MonitorSmartphone,
        external: true,
        allow: (p) => p.role === 'superadmin',
      },
    ],
  },
];

export const ALL_NAV = NAV.flatMap((s) => s.items).filter((i) => !i.external);
export const BrandIcon = Activity;
