import { requireAdminPage } from "../../lib/admin.mjs";
import AdminWorkspace from "../../components/admin/AdminWorkspace";
import { shanghaiNow } from "../../components/model";
import "@douyinfe/semi-ui/lib/es/_base/base.css";
import "./admin.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "场地管理 · 集智 AI" };

export default async function AdminPage() {
  const initialData = await requireAdminPage();
  return <AdminWorkspace initialData={initialData} initialNow={shanghaiNow()} />;
}
