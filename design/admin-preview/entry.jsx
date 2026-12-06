import { createRoot } from "react-dom/client";
import { useState } from "react";
import AdminWorkspace from "../../components/admin/AdminWorkspace";
import { demoTransport, snapshot } from "./demo-store";
import "../../app/globals.css";
import "../../app/admin/admin.css";

function Demo() {
  const [catalog, showCatalog] = useState(false);
  const [session, setSession] = useState(0);
  const data = snapshot();
  function follow(event) {
    const anchor = event.target.closest("a[href]");
    if (!anchor) return;
    const path = anchor.getAttribute("href");
    if (path === "/" || path === "/admin") {
      event.preventDefault();
      showCatalog(path === "/");
      setSession(session + 1);
      window.scrollTo(0, 0);
    }
  }
  return (
    <div onClick={follow}>
      <div className="demo-note">
        交互演示 · 使用虚构数据，刷新页面恢复初始台账
      </div>
      {catalog ? (
        <main className="workspace">
          <a href="/admin">← 返回场地管理</a>
          <div className="page-title">
            <div>
              <h1>可预约会议室</h1>
              <p>员工端台账预览，显示本次演示中已开放的房间。</p>
            </div>
          </div>
          {data.sites.map((site) => {
            const open = data.rooms.filter(
              (r) => r.active && r.siteId === site.id,
            );
            return open.length ? (
              <section className="panel demo-list" key={site.id}>
                <h2>{site.name}</h2>
                {open.map((r) => (
                  <div key={r.id}>
                    <b>{r.name}</b>
                    <span>
                      {r.location} · {r.capacity} 人 · 负责人{" "}
                      {r.managerNames.join("、")}
                    </span>
                  </div>
                ))}
              </section>
            ) : null;
          })}
          {!data.rooms.some((r) => r.active) && <p>当前没有开放的会议室。</p>}
        </main>
      ) : (
        <AdminWorkspace
          key={session}
          initialData={data}
          transport={demoTransport}
        />
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<Demo />);
