import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "管理后台 · 松山湖产业空间",
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return children;
}
