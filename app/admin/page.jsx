import { requireAdminPage } from "../../lib/admin.mjs";
import AdminWorkspace from "../../components/admin/AdminWorkspace";
import "./admin.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "场地管理 · 会务台" };

export default async function AdminPage() {
  const initialData = await requireAdminPage();
  return <AdminWorkspace initialData={initialData} />;
}
