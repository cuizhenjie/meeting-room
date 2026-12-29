"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  CalendarDays,
  ChevronRight,
  ListChecks,
  MapPin,
  Monitor,
  Plus,
  RotateCw,
  UserRound,
  UsersRound,
} from "lucide-react";
import BookingForm from "./BookingForm";
import BookingDetail from "./BookingDetail";
import {
  active,
  checkSlot,
  dayAt,
  finished,
  homeReviewPath,
  isFuture,
  labelDate,
  monday,
  shanghaiNow,
  slot,
  today,
} from "./model";
import { Filters, Header, Problem, Status, managesRooms, useWorkspaceData } from "./shared";
import {
  DayStrip,
  SelectionBar,
  SlotMatrix,
  WeekSwitch,
  sevenDays,
  roomPath,
} from "./Schedule";

const sortBySlot = (a, b) =>
  (slot(a).date + slot(a).start).localeCompare(slot(b).date + slot(b).start);
export default function Workspace({
  initialBooking,
  initialRoom,
  initialDate,
  adminDenied = false,
  guest = false,
}) {
  const { data, error, reload } = useWorkspaceData(guest);
  const home = guest ? "/guest" : "/";
  const [requestedTab, setTab] = useState("calendar"),
    [history, showHistory] = useState(false);
  const tab = requestedTab === "inbox" && data && !managesRooms(data) ? "calendar" : requestedTab;
  const [date, setDate] = useState(() => initialDate || today()),
    [week, setWeek] = useState(false);
  const [site, setSite] = useState(""),
    [room, setRoom] = useState("");
  const [selection, setSelection] = useState(null),
    [modal, setModal] = useState(
      initialBooking ? { kind: "detail", id: initialBooking } : null,
    );
  // The keyed matrix remounts on date/filter changes, but an old touch can
  // release onto its replacement. Keep that one-click guard across remounts.
  const suppressSelectionClick = useRef(false);
  const [notice, setNotice] = useState("");
  const single = initialRoom != null,
    rooms = data?.rooms || [];
  const target = single ? rooms.find((r) => r.id === initialRoom) : null;
  const bookable = rooms.filter((r) => r.active !== false);
  const siteFilter = bookable.some((r) => r.site === site) ? site : "";
  const roomFilter = bookable.some(
    (r) => r.id === room && (!siteFilter || r.site === siteFilter),
  )
    ? room
    : "";
  const visible = bookable.filter(
    (r) =>
      (!siteFilter || r.site === siteFilter) &&
      (!roomFilter || r.id === roomFilter),
  );
  const lookup = new Map(rooms.map((r) => [r.id, r]));
  const b =
    modal?.kind === "detail" && data?.bookings.find((x) => x.id === modal.id);
  const reviewer = !guest && !single && !error && tab === "calendar" && data?.user?.isSuperAdmin
    ? data.user
    : null;
  const [reviewMinute, setReviewMinute] = useState(shanghaiNow);
  useEffect(() => {
    if (!reviewer) return;
    let timer;
    function tick() {
      setReviewMinute(shanghaiNow());
      timer = setTimeout(tick, 60000 - Date.now() % 60000);
    }
    tick();
    return () => clearTimeout(timer);
  }, [reviewer]);
  const reviews = useMemo(
    () => new Set(reviewer
      ? data.bookings.filter((entry) => homeReviewPath(reviewer, entry, reviewMinute))
      : []),
    [data, reviewer, reviewMinute],
  );

  const syncTab = useCallback(() => {
    if (single) return;
    const view = window.location.hash.slice(1);
    setTab(view === "mine" || (view === "inbox" && !guest) ? view : "calendar");
    showHistory(false);
    setSelection(null);
    setNotice("");
  }, [single, guest]);
  useEffect(() => {
    syncTab();
    window.addEventListener("hashchange", syncTab);
    return () => window.removeEventListener("hashchange", syncTab);
  }, [syncTab]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && !modal)
        reload().catch(() => {});
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [modal, reload]);
  const changeDate = (value) => {
    setDate(value);
    setSelection(null);
    setNotice("");
  };
  const openDetail = (id) => {
    setNotice("");
    setModal({ kind: "detail", id });
  };
  function openScheduleBooking(booking) {
    const path = homeReviewPath(reviewer, booking);
    if (path) window.location.assign(path);
    else openDetail(booking.id);
  }
  function openForm(r, d, range) {
    setNotice("");
    setModal({ kind: "create", room: r, day: d, range });
  }
  async function created(id, files) {
    setSelection(null);
    if (!single) {
      setTab("mine");
      showHistory(false);
      window.history.replaceState(null, "", home + "#mine");
    }
    setNotice(
      files.length
        ? "预约已提交，部分附件未上传，可在详情重试。"
        : "预约已提交，等待负责人审批。",
    );
    setModal({ kind: "detail", id, files });
    await reload().catch(() => {});
  }
  async function changed() {
    setModal(null);
    setNotice("预约状态已更新。");
    await reload().catch(() => {});
  }
  const columns = single
    ? target
      ? sevenDays(monday(date)).map((d) => ({ room: target, date: d }))
      : []
    : visible.map((r) => ({ room: r, date }));
  const issue =
    selection && !bookable.some((r) => r.id === selection.roomId)
      ? "该会议室已停用，请重新选择。"
      : selection
        ? checkSlot(data?.bookings || [], selection.roomId, selection)
        : "";
  const isMatrix = tab === "calendar" && (single || !week);
  const handleWeek = (v) => {
    setWeek(v);
    setSelection(null);
  };
  return (
    <>
      <Header data={data} activeTab={tab} guest={guest} />
      <main className={"workspace" + (isMatrix ? " with-summary" : "")}>
        {single && (
          <a className="back-link" href={home}>
            <ArrowLeft size={15} />
            返回时段预约
          </a>
        )}
        <div className="page-title">
          <div>
            <h1>
              {single
                ? target?.name || "会议室概览"
                : tab === "mine"
                  ? "我的预约"
                  : tab === "inbox"
                    ? "负责人审批"
                    : guest ? "访客预约" : "会议室预约"}
            </h1>
            {single && target ? (
              <p className="location-line">
                <MapPin size={14} />
                {target.site} · {target.location}
              </p>
            ) : (
              <p>
                {tab === "calendar"
                  ? "选择会议室与连续空闲时段"
                  : tab === "mine"
                    ? "跟进申请进度与改期建议"
                    : "查看并处理所负责会议室的预约"}
              </p>
            )}
          </div>
          {!single && (
            <button
              className="quick-book"
              disabled={!visible.length}
              onClick={() =>
                openForm(visible[0]?.id, date < today() ? today() : date)
              }
            >
              <Plus aria-hidden="true" size={16} />
              预约会议室
            </button>
          )}
        </div>
        {adminDenied && (
          <p className="notice" role="status">
            当前账号没有管理后台权限。
          </p>
        )}
        {guest && !single && (
          <p className="guest-note">
            预约时请填写姓名和联系方式。此浏览器可在访客凭据有效期内（30 天）查看审批结果、处理改期或取消预约。
          </p>
        )}
        <Problem message={error} />
        {error && (
          <button onClick={() => reload().catch(() => {})}>刷新数据</button>
        )}
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        {!data && !error && (
          <p className="panel empty" role="status">
            正在读取会议室…
          </p>
        )}
        {data && single && !target && (
          <section className="panel empty">
            <h2>未找到该会议室</h2>
            <p>房间资料可能已变更。</p>
            <a className="btn" href={home}>
              返回时段预约
            </a>
          </section>
        )}
        {data && tab === "calendar" && (!single || target) && (
          <>
            {reviews.size > 0 && (
              <a className="home-review-link" href="/admin#review">
                <ListChecks size={18} aria-hidden="true" />
                <strong>有 {reviews.size} 条预约待审核</strong>
                <span>查看列表</span>
                <ChevronRight size={16} aria-hidden="true" />
              </a>
            )}
            {single && target.active === false && (
              <p className="notice">该会议室已停用，可查看历史排期。</p>
            )}
            {single && (
              <div className="room-facts">
                <span>
                  <UsersRound size={15} />
                  {target.capacity} 人
                </span>
                <span>
                  <Monitor size={15} />
                  {target.equipment?.join("、") || "未登记设备"}
                </span>
                {!guest && <span>
                  <UserRound size={15} />
                  负责人 {(target.managerNames || []).join("、") || "待配置"}
                </span>}
              </div>
            )}
            <section
              className="schedule-panel panel"
              aria-label={single ? "单间预约概览" : "会议室排期"}
            >
              {single ? (
                <div className="schedule-tools">
                  <h2>一周排期</h2>
                  <WeekSwitch date={date} change={changeDate} />
                </div>
              ) : (
                <>
                  <div className="schedule-tools">
                    <Filters
                      rooms={bookable}
                      site={siteFilter}
                      room={roomFilter}
                      changeSite={(v) => {
                        setSite(v);
                        setRoom("");
                        setSelection(null);
                      }}
                      changeRoom={(v) => {
                        setRoom(v);
                        setSelection(null);
                      }}
                    />
                    <div className="views">
                      <button
                        aria-pressed={!week}
                        onClick={() => handleWeek(false)}
                      >
                        日视图
                      </button>
                      <button
                        aria-pressed={week}
                        onClick={() => handleWeek(true)}
                      >
                        周视图
                      </button>
                    </div>
                  </div>
                  {week ? (
                    <WeekSwitch date={date} change={changeDate} />
                  ) : (
                    <DayStrip date={date} onChange={changeDate} />
                  )}
                </>
              )}
              {single || !week ? (
                <SlotMatrix
                  key={(single ? "single" : "all") + date + site + room}
                  columns={columns}
                  bookings={data.bookings}
                  selection={selection}
                  select={setSelection}
                  suppressClickRef={suppressSelectionClick}
                  reviews={reviews}
                  open={openScheduleBooking}
                  single={single}
                  guest={guest}
                />
              ) : (
                <Week
                  guest={guest}
                  rooms={visible}
                  bookings={data.bookings}
                  date={date}
                  reviews={reviews}
                  open={openScheduleBooking}
                  select={(d) => {
                    changeDate(d);
                    setWeek(false);
                  }}
                />
              )}
            </section>
          </>
        )}
        {data && tab !== "calendar" && (
          <Records
            tab={tab}
            data={data}
            lookup={lookup}
            history={history}
            showHistory={showHistory}
            open={openDetail}
            reload={reload}
          />
        )}
        {data && modal?.kind === "detail" && !b && (
          <p className="notice" role="status">
            正在查找预约或该预约已不可见。{" "}
            <button onClick={() => reload().catch(() => {})}>重新读取</button>
            <button onClick={() => setModal(null)}>返回</button>
          </p>
        )}
        {data && modal?.kind === "create" && (
          <BookingForm
            data={data}
            roomId={modal.room}
            day={modal.day}
            initialRange={modal.range}
            close={() => setModal(null)}
            created={created}
            refresh={reload}
          />
        )}
        {data && b && (
          <BookingDetail
            key={b.id}
            data={data}
            booking={b}
            initialFiles={modal.files}
            close={() => setModal(null)}
            refresh={reload}
            changed={changed}
          />
        )}
      </main>
      {data && isMatrix && (!single || (target && target.active !== false)) && (
        <SelectionBar
          selection={selection}
          rooms={rooms}
          error={issue}
          clear={() => setSelection(null)}
          confirm={() => {
            if (selection && !issue)
              openForm(selection.roomId, selection.date, {
                date: selection.date,
                start: selection.start,
                end: selection.end,
              });
          }}
        />
      )}
    </>
  );
}
function Records({ tab, data, lookup, history, showHistory, open, reload }) {
  const mine = tab === "mine";
  const all = data.bookings.filter((b) =>
    mine
      ? b.ownerId === data.user.id
      : lookup.get(b.roomId)?.managerIds.includes(data.user.id),
  );
  const list = all
    .filter(
      (b) =>
        history ||
        (mine
          ? active(b) &&
            !finished(b) &&
            (b.status === "approved" || isFuture(slot(b)))
          : b.ownerId !== data.user.id &&
            b.status === "pending" &&
            isFuture(slot(b))),
    )
    .sort(sortBySlot);
  return (
    <section className="panel">
      <div className="toolbar">
        <div className="views">
          <button aria-pressed={!history} onClick={() => showHistory(false)}>
            {mine ? "进行中" : "待我审批"}
          </button>
          <button aria-pressed={history} onClick={() => showHistory(true)}>
            全部记录
          </button>
        </div>
        <button className="quiet" onClick={() => reload().catch(() => {})}>
          <RotateCw size={14} />
          刷新
        </button>
      </div>
      {list.length ? (
        <div className="records">
          {list.map((b) => {
            const s = slot(b),
              r = lookup.get(b.roomId);
            return (
              <button className="record" key={b.id} onClick={() => open(b.id)}>
                <span className="date-stamp">
                  <small>{Number(s.date.slice(5, 7))}月</small>
                  <b>{s.date.slice(8)}</b>
                </span>
                <span className="record-body">
                  <strong>{b.purpose || "会议预约"}</strong>
                  <small>
                    {r?.name} · {s.start}–{s.end}
                  </small>
                </span>
                <Status value={b.status} />
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      ) : (
        <div className="empty">
          <CalendarDays size={26} aria-hidden="true" />
          <p>
            {history
              ? "暂无历史预约"
              : mine
                ? "暂无进行中的预约"
                : "暂无待审批的预约"}
          </p>
        </div>
      )}
    </section>
  );
}
function Week({ rooms, bookings, date, reviews, open, select, guest }) {
  const days = Array.from({ length: 7 }, (_, i) => dayAt(monday(date), i));
  return (
    <div className="week-scroll" tabIndex="0">
      <table className="week">
        <thead>
          <tr>
            <th>会议室</th>
            {days.map((d) => (
              <th key={d}>
                <button onClick={() => select(d)}>{labelDate(d)}</button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rooms.map((r) => (
            <tr key={r.id}>
              <th scope="row">
                <a href={roomPath(r.id, date, guest)}>{r.name}</a>
                <small>{r.site}</small>
              </th>
              {days.map((d) => {
                const bs = bookings
                  .filter(
                    (b) => b.roomId === r.id && active(b) && slot(b).date === d,
                  )
                  .sort(sortBySlot);
                return (
                  <td key={d}>
                    {bs.length ? (
                      bs.map((b) => (
                        <button
                          className={"tile " + b.status}
                          disabled={b.status === "busy"}
                          aria-description={reviews.has(b) ? "进入预约审核列表" : undefined}
                          onClick={() => open(b)}
                          key={b.id}
                        >
                          <b>
                            {slot(b).start}–{slot(b).end}
                          </b>
                          {b.purpose && <span>{b.purpose}</span>}
                          {reviews.has(b) ? <span>待审核</span> : !b.purpose && <span>已占用</span>}
                        </button>
                      ))
                    ) : (
                      <button className="available" onClick={() => select(d)}>
                        查看时段
                      </button>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
