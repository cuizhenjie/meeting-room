import "./globals.css";

export const metadata = {
  title: "集智 AI · 会议室预约",
  description: "内部会议室排期与预约审批",
};
export const viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#f3f4f6",
  viewportFit: "cover",
};

export default function RootLayout({ children }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
