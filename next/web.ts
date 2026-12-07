/**
 * 외부 빌드 없이 서버에 그대로 싣는 자체 포함형 웹 UI.
 * 세션 목록·메시지 조회·프롬프트 전송만 담당하고, 인증은 API와 같은 Basic 방식을 쓴다.
 */
export const WEB_HTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>croakcode web</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #101214;
    --panel: #171a1d;
    --line: #2a2f34;
    --text: #e6e9ec;
    --muted: #8b949e;
    --accent: #7ee787;
    --danger: #ff7b72;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    background: var(--bg);
    color: var(--text);
    font: 14px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  header {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  }
  header h1 { margin: 0; font-size: 15px; letter-spacing: .04em; }
  #status { color: var(--muted); font-size: 12px; }
  #status.bad { color: var(--danger); }
  #login-form { margin-left: auto; display: flex; gap: 6px; align-items: center; }
  input, textarea, button {
    font: inherit;
    color: var(--text);
    background: #0d0f11;
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 6px 9px;
  }
  input:focus, textarea:focus { outline: 1px solid var(--accent); }
  button { cursor: pointer; background: #20252a; }
  button:hover { border-color: var(--accent); }
  button:disabled { opacity: .5; cursor: default; }
  main {
    display: grid;
    grid-template-columns: minmax(220px, 280px) 1fr;
    height: calc(100vh - 57px);
  }
  aside {
    border-right: 1px solid var(--line);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 0;
  }
  aside .row { display: flex; gap: 6px; }
  aside .row input { flex: 1; min-width: 0; }
  #sessions { list-style: none; margin: 0; padding: 0; overflow: auto; }
  #sessions button {
    width: 100%;
    text-align: left;
    border-color: transparent;
    background: transparent;
    padding: 7px 8px;
    margin-bottom: 2px;
  }
  #sessions button.active { background: #20252a; border-color: var(--line); }
  #sessions .title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #sessions .meta { display: block; color: var(--muted); font-size: 11px; }
  #sessions .busy { color: var(--accent); }
  section { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  #session-title {
    padding: 12px 16px;
    border-bottom: 1px solid var(--line);
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  #messages { flex: 1; overflow: auto; padding: 16px; }
  #permission-banner { border-bottom: 1px solid #6b4b00; background: #2b210d; padding: 10px 16px; display: none; }
  #permission-banner.show { display: block; }
  #permission-banner .permission-item { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 0; }
  #permission-banner .permission-item + .permission-item { border-top: 1px solid #6b4b00; }
  #permission-banner pre { flex: 1 1 280px; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: #ffd479; }
  #permission-banner button.approve { border-color: #2f7d32; }
  #permission-banner button.reject { border-color: #8b2f2f; }
  #session-actions { display: flex; gap: 6px; margin-left: auto; }
  #session-actions button { padding: 3px 8px; font-size: 12px; }
  #session-title { display: flex; align-items: center; gap: 8px; }
  .msg { border-left: 2px solid var(--line); padding: 0 0 14px 12px; margin-bottom: 14px; }
  .msg.user { border-left-color: #58a6ff; }
  .msg.assistant { border-left-color: var(--accent); }
  .msg .role { color: var(--muted); font-size: 11px; text-transform: uppercase; letter-spacing: .08em; }
  .msg .text { white-space: pre-wrap; overflow-wrap: anywhere; margin-top: 4px; }
  .msg img { max-width: 100%; max-height: 320px; border-radius: 6px; margin-top: 8px; }
  .msg details { margin-top: 8px; color: var(--muted); }
  .msg pre { white-space: pre-wrap; overflow-wrap: anywhere; background: #0d0f11; padding: 8px; border-radius: 6px; }
  #composer { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px; border-top: 1px solid var(--line); }
  #prompt { flex: 1; min-height: 64px; max-height: 220px; resize: vertical; }
  #attachments { display: flex; flex-wrap: wrap; gap: 8px; width: 100%; }
  #attachments .chip { display: flex; align-items: center; gap: 6px; border: 1px solid var(--line); border-radius: 6px; padding: 3px 6px; font-size: 12px; }
  #attachments img { width: 42px; height: 42px; object-fit: cover; border-radius: 4px; }
  #attachments button { padding: 0 5px; background: transparent; }
  .attach { cursor: pointer; border: 1px solid var(--line); border-radius: 6px; padding: 6px 9px; background: #20252a; }
  .attach input { display: none; }
  #empty { color: var(--muted); text-align: center; margin-top: 18vh; }
  @media (max-width: 720px) {
    main { grid-template-columns: 1fr; height: auto; }
    aside { border-right: 0; border-bottom: 1px solid var(--line); max-height: 34vh; }
    section { min-height: 66vh; }
    #login-form input { width: 92px; }
  }
</style>
</head>
<body>
<header>
  <h1>croakcode</h1>
  <span id="status">연결 중...</span>
  <form id="login-form">
    <input id="username" value="croakcode" aria-label="사용자 이름" autocomplete="username">
    <input id="password" type="password" placeholder="서버 비밀번호" aria-label="서버 비밀번호" autocomplete="current-password">
    <button type="submit">연결</button>
    <button type="button" id="logout">해제</button>
  </form>
</header>
<main>
  <aside>
    <div class="row">
      <input id="filter" placeholder="세션 검색">
      <button type="button" id="new-session">새 세션</button>
    </div>
    <ul id="sessions"></ul>
  </aside>
  <section>
    <div id="session-title"><span id="session-label">세션을 선택하세요</span><span id="session-actions" hidden><button type="button" id="abort-session">중단</button><button type="button" id="delete-session">삭제</button></span></div>
    <div id="permission-banner"></div>
    <div id="messages"><div id="empty">왼쪽에서 세션을 고르거나 새 세션을 만드세요.</div></div>
    <form id="composer">
      <div id="attachments"></div>
      <textarea id="prompt" placeholder="메시지를 입력하세요 (Ctrl+Enter로 전송, 이미지는 붙여넣기 가능)"></textarea>
      <label class="attach">이미지<input id="files" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple></label>
      <button type="submit" id="send">보내기</button>
    </form>
  </section>
</main>
<script>
(function () {
  "use strict";
  var state = {
    auth: sessionStorage.getItem("croakcode.auth") || "",
    sessions: [],
    status: {},
    current: null,
    busy: false,
    attachments: [],
    permissions: []
  };
  function $(id) { return document.getElementById(id); }
  function setStatus(text, bad) {
    var node = $("status");
    node.textContent = text;
    node.className = bad ? "bad" : "";
  }
  function authHeaders(extra) {
    var headers = extra || {};
    if (state.auth) headers.Authorization = "Basic " + state.auth;
    return headers;
  }
  function basicCredential(username, password) {
    var bytes = new TextEncoder().encode(username + ":" + password);
    var binary = "";
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }
  async function api(path, options) {
    options = options || {};
    options.headers = authHeaders(options.headers || {});
    var response = await fetch(path, options);
    if (response.status === 401) {
      setStatus("인증 필요", true);
      throw new Error("서버 인증이 필요합니다");
    }
    if (!response.ok) {
      var text = await response.text();
      var message = text || ("HTTP " + response.status);
      try {
        var parsed = JSON.parse(text);
        if (parsed && parsed.error && parsed.error.message) message = parsed.error.message;
      } catch (error) {}
      throw new Error(message);
    }
    if (response.status === 204) return null;
    return response.json();
  }
  function titleOf(item) {
    return item.title || item.slug || item.id;
  }
  function renderSessions() {
    var list = $("sessions");
    var filter = $("filter").value.trim().toLowerCase();
    list.textContent = "";
    var shown = 0;
    state.sessions.forEach(function (item) {
      var label = titleOf(item) + " " + item.id;
      if (filter && label.toLowerCase().indexOf(filter) < 0) return;
      shown += 1;
      var li = document.createElement("li");
      var button = document.createElement("button");
      button.type = "button";
      button.className = item.id === state.current ? "active" : "";
      var title = document.createElement("span");
      title.className = "title";
      title.textContent = titleOf(item);
      var meta = document.createElement("span");
      meta.className = "meta";
      var status = state.status[item.id];
      var suffix = status && status.type === "busy" ? " · 실행 중" : status && status.type === "error" ? " · 오류" : "";
      meta.textContent = item.id.slice(-10) + suffix;
      if (suffix.indexOf("실행") >= 0) meta.className = "meta busy";
      button.appendChild(title);
      button.appendChild(meta);
      button.addEventListener("click", function () { openSession(item.id); });
      li.appendChild(button);
      list.appendChild(li);
    });
    if (shown === 0) {
      var empty = document.createElement("li");
      empty.className = "meta";
      empty.textContent = state.sessions.length === 0 ? "저장된 세션이 없습니다." : "검색 결과가 없습니다.";
      list.appendChild(empty);
    }
  }
  function renderMessages(messages) {
    var root = $("messages");
    root.textContent = "";
    if (!messages || messages.length === 0) {
      var empty = document.createElement("div");
      empty.id = "empty";
      empty.textContent = "아직 메시지가 없습니다. 아래에 프롬프트를 보내 보세요.";
      root.appendChild(empty);
      return;
    }
    messages.forEach(function (message) {
      var info = message.info || {};
      var parts = message.parts || [];
      if (parts.length === 0) return;
      var article = document.createElement("article");
      article.className = "msg " + (info.role || "");
      var role = document.createElement("div");
      role.className = "role";
      role.textContent = (info.role || "message") + (info.agent ? " · " + info.agent : "");
      article.appendChild(role);
      parts.forEach(function (part) {
        if (part.type === "text" && typeof part.text === "string") {
          var text = document.createElement("div");
          text.className = "text";
          text.textContent = part.text;
          article.appendChild(text);
        } else if (part.type === "file" && typeof part.url === "string") {
          var image = document.createElement("img");
          image.src = part.url;
          image.alt = part.filename || "첨부 이미지";
          article.appendChild(image);
        } else if (part.type === "tool") {
          var details = document.createElement("details");
          var summary = document.createElement("summary");
          summary.textContent = "도구: " + (part.tool || "unknown");
          details.appendChild(summary);
          var pre = document.createElement("pre");
          pre.textContent = JSON.stringify(part.state || {}, null, 2);
          details.appendChild(pre);
          article.appendChild(details);
        }
      });
      if (article.children.length > 1) root.appendChild(article);
    });
    if (root.children.length === 0) {
      var empty = document.createElement("div");
      empty.id = "empty";
      empty.textContent = "표시할 메시지가 없습니다.";
      root.appendChild(empty);
    }
    root.scrollTop = root.scrollHeight;
  }
  async function refreshSessions() {
    var list = await api("/session?limit=100");
    state.sessions = list;
    renderSessions();
    return list;
  }
  async function refreshStatuses() {
    if (state.sessions.length === 0) return;
    state.status = await api("/session/status");
    renderSessions();
  }
  async function openSession(id) {
    var item = state.sessions.find(function (entry) { return entry.id === id; });
    state.current = id;
    state.permissions = [];
    renderPermissions();
    $("session-label").textContent = item ? titleOf(item) + "  (" + id + ")" : id;
    $("session-actions").hidden = false;
    renderSessions();
    setStatus("불러오는 중...");
    try {
      var messages = await api("/session/" + encodeURIComponent(id) + "/message");
      renderMessages(messages);
      await refreshPermissions();
      setStatus("준비됨");
    } catch (error) {
      setStatus(error.message, true);
    }
  }
  function renderPermissions() {
    var banner = $("permission-banner");
    banner.textContent = "";
    if (!state.permissions || state.permissions.length === 0) {
      banner.className = "";
      return;
    }
    banner.className = "show";
    state.permissions.forEach(function (approval) {
      var item = document.createElement("div");
      item.className = "permission-item";
      var label = document.createElement("pre");
      label.textContent = approval.title || ("승인 필요: " + approval.permission);
      var approve = document.createElement("button");
      approve.type = "button";
      approve.className = "approve";
      approve.textContent = "이번만 승인";
      approve.addEventListener("click", function () { replyPermission(approval.id, "once"); });
      var reject = document.createElement("button");
      reject.type = "button";
      reject.className = "reject";
      reject.textContent = "거부";
      reject.addEventListener("click", function () { replyPermission(approval.id, "reject"); });
      item.appendChild(label);
      item.appendChild(approve);
      item.appendChild(reject);
      banner.appendChild(item);
    });
  }
  async function refreshPermissions() {
    if (!state.current) {
      state.permissions = [];
      renderPermissions();
      return;
    }
    try {
      state.permissions = await api("/session/" + encodeURIComponent(state.current) + "/permission");
      renderPermissions();
    } catch (error) {
      // 권한 조회 실패가 대화 갱신을 막지 않는다.
    }
  }
  async function replyPermission(id, reply) {
    try {
      await api("/permission/" + encodeURIComponent(id) + "/reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reply: reply })
      });
      await refreshPermissions();
    } catch (error) {
      setStatus(error.message, true);
    }
  }
  async function abortCurrent() {
    if (!state.current) return;
    try {
      await api("/session/" + encodeURIComponent(state.current) + "/abort", { method: "POST" });
      setStatus("중단 요청됨");
      await refreshPermissions();
    } catch (error) {
      setStatus(error.message, true);
    }
  }
  async function deleteCurrent() {
    if (!state.current) return;
    if (!confirm("이 세션을 삭제할까요?")) return;
    try {
      await api("/session/" + encodeURIComponent(state.current), { method: "DELETE" });
      state.current = null;
      state.permissions = [];
      renderPermissions();
      $("session-label").textContent = "세션을 선택하세요";
      $("session-actions").hidden = true;
      $("messages").textContent = "";
      await refreshSessions();
      setStatus("삭제됨");
    } catch (error) {
      setStatus(error.message, true);
    }
  }
  async function createSession() {
    try {
      setStatus("세션 만드는 중...");
      var created = await api("/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}"
      });
      await refreshSessions();
      await openSession(created.id);
    } catch (error) {
      setStatus(error.message, true);
    }
  }
  $("login-form").addEventListener("submit", async function (event) {
    event.preventDefault();
    var username = $("username").value.trim() || "croakcode";
    var password = $("password").value;
    state.auth = basicCredential(username, password);
    sessionStorage.setItem("croakcode.auth", state.auth);
    $("password").value = "";
    try {
      await refreshSessions();
      setStatus("연결됨");
    } catch (error) {
      setStatus(error.message, true);
    }
  });
  $("logout").addEventListener("click", function () {
    state.auth = "";
    sessionStorage.removeItem("croakcode.auth");
    state.sessions = [];
    state.current = null;
    state.status = {};
    renderSessions();
    $("messages").textContent = "";
    $("session-label").textContent = "세션을 선택하세요";
    $("session-actions").hidden = true;
    state.permissions = [];
    renderPermissions();
    setStatus("연결 해제됨");
  });
  function renderAttachments() {
    var root = $("attachments");
    root.textContent = "";
    state.attachments.forEach(function (item, index) {
      var chip = document.createElement("span");
      chip.className = "chip";
      var image = document.createElement("img");
      image.src = item.url;
      image.alt = item.name;
      var name = document.createElement("span");
      name.textContent = item.name;
      var remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.title = "첨부 제거";
      remove.addEventListener("click", function () {
        state.attachments.splice(index, 1);
        renderAttachments();
      });
      chip.appendChild(image);
      chip.appendChild(name);
      chip.appendChild(remove);
      root.appendChild(chip);
    });
  }
  function readAttachment(file) {
    return new Promise(function (resolve, reject) {
      if (!/^image\/(png|jpe?g|gif|webp)$/i.test(file.type)) {
        reject(new Error("png, jpeg, gif, webp 이미지만 붙일 수 있습니다"));
        return;
      }
      if (file.size === 0 || file.size > 5 * 1024 * 1024) {
        reject(new Error("이미지는 5MiB 이하여야 합니다"));
        return;
      }
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error("이미지를 읽지 못했습니다")); };
      reader.onload = function () {
        resolve({ name: file.name || "clipboard", mime: file.type, url: String(reader.result) });
      };
      reader.readAsDataURL(file);
    });
  }
  async function addFiles(files) {
    var list = Array.prototype.slice.call(files || []);
    for (var i = 0; i < list.length; i++) {
      if (state.attachments.length >= 4) {
        setStatus("이미지는 메시지당 4개까지 붙일 수 있습니다", true);
        break;
      }
      try {
        state.attachments.push(await readAttachment(list[i]));
      } catch (error) {
        setStatus(error.message, true);
      }
    }
    renderAttachments();
  }
  $("files").addEventListener("change", function (event) {
    addFiles(event.target.files);
    event.target.value = "";
  });
  $("prompt").addEventListener("paste", function (event) {
    var items = event.clipboardData && event.clipboardData.items;
    if (!items) return;
    var files = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === "file") {
        var file = items[i].getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      event.preventDefault();
      addFiles(files);
    }
  });
  $("new-session").addEventListener("click", createSession);
  $("abort-session").addEventListener("click", abortCurrent);
  $("delete-session").addEventListener("click", deleteCurrent);
  $("filter").addEventListener("input", renderSessions);
  $("composer").addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!state.current || state.busy) return;
    var text = $("prompt").value.trim();
    if (!text && state.attachments.length === 0) return;
    var parts = [];
    if (text) parts.push({ type: "text", text: text });
    state.attachments.forEach(function (item) {
      parts.push({ type: "file", mime: item.mime, filename: item.name, url: item.url });
    });
    state.busy = true;
    $("send").disabled = true;
    setStatus("모델 응답 대기 중...");
    try {
      await api("/session/" + encodeURIComponent(state.current) + "/message", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ parts: parts })
      });
      $("prompt").value = "";
      state.attachments = [];
      renderAttachments();
      await openSession(state.current);
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      state.busy = false;
      $("send").disabled = false;
    }
  });
  $("prompt").addEventListener("keydown", function (event) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      $("composer").requestSubmit();
    }
  });
  refreshSessions().then(function () {
    setStatus("연결됨");
  }).catch(function () {});
  setInterval(function () {
    refreshStatuses().catch(function () {});
    refreshPermissions().catch(function () {});
  }, 2000);
})();
</script>
</body>
</html>
`
