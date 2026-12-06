export default function LoadingAdmin() {
  return (
    <main className="workspace" aria-busy="true">
      <h1>场地管理</h1>
      <p className="muted" role="status">
        正在读取管理台账…
      </p>
    </main>
  );
}
