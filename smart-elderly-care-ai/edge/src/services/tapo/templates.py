"""
TỔNG QUAN FILE: templates.py (edge/src/services/tapo/templates.py)
- Vai trò: Chứa chuỗi hằng số HTML/CSS/JavaScript hoàn chỉnh (`PAGE`) cho bảng điều khiển cục bộ Tapo Camera Console.
- Nơi sử dụng: Được HTTP web server của Edge service (`edge/src/services/tapo/`) trả về tại trang chủ console cục bộ.
- Chức năng trên giao diện: Xem luồng video MJPEG trực tiếp, điều khiển xoay góc PTZ, bật/tắt AI té ngã YOLO-Pose và âm thanh YAMNet,
  đàm thoại 2 chiều, test loa và quản lý file ghi hình MP4 cục bộ.
"""

# Mẫu HTML/CSS/JS một trang cho bảng điều khiển cục bộ Tapo Camera
PAGE = """<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Smart Elderly Care — Tapo Camera Console</title>
<style>
  :root{
    --bg:#fffaf5;--panel:#ffffff;--panel2:#fff7ed;--border:#fed7aa;
    --text:#1e293b;--muted:#64748b;--primary:#ea580c;--primary-h:#c2410c;
    --ok:#16a34a;--warn:#d97706;--danger:#dc2626;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text);line-height:1.45;padding:18px}
  .wrap{max-width:1240px;margin:0 auto}
  header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px;padding:14px 18px;background:var(--panel);border:1px solid var(--border);border-radius:14px;box-shadow:0 2px 10px rgba(234,88,12,.06)}
  .brand{display:flex;align-items:center;gap:12px}
  .dot{width:10px;height:10px;border-radius:50%;background:var(--ok);box-shadow:0 0 8px rgba(22,163,74,.5)}
  .dot.off{background:var(--danger);box-shadow:0 0 8px rgba(220,38,38,.5)}
  h1{font-size:18px;font-weight:700;color:#0f172a}
  .sub{font-size:12px;color:var(--muted)}
  .alert-bar{display:none;align-items:center;gap:10px;padding:10px 14px;margin-bottom:14px;background:#fef2f2;border:1px solid var(--danger);border-radius:10px;color:#b91c1c;font-weight:600;font-size:14px}
  .alert-bar.show{display:flex}
  .grid{display:grid;grid-template-columns:1.65fr 1fr;gap:16px}
  @media(max-width:960px){.grid{grid-template-columns:1fr}}
  .card{background:var(--panel);border:1px solid var(--border);border-radius:14px;padding:16px;box-shadow:0 2px 10px rgba(15,23,42,.04)}
  .card-title{font-size:14px;font-weight:700;color:#0f172a;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;gap:8px}
  .video-box{position:relative;background:#0f172a;border-radius:12px;overflow:hidden;border:1px solid var(--border);aspect-ratio:16/9}
  .video-box img{width:100%;height:100%;object-fit:contain;display:block}
  .live-pill{position:absolute;top:10px;left:10px;background:rgba(15,23,42,.72);color:#fff;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;display:flex;align-items:center;gap:6px;border:1px solid rgba(255,255,255,.2)}
  .live-pill i{width:7px;height:7px;border-radius:50%;background:#ef4444;display:inline-block}
  .toolbar{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
  button,.btn{background:var(--panel);color:var(--text);border:1px solid var(--border);border-radius:9px;padding:8px 13px;font-size:13px;font-weight:600;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px;transition:.15s}
  button:hover,.btn:hover{border-color:var(--primary);background:var(--panel2);color:var(--primary)}
  button.primary{background:var(--primary);border-color:var(--primary);color:#fff}
  button.primary:hover{background:var(--primary-h);color:#fff}
  button.danger{background:#fef2f2;border-color:#fecaca;color:#dc2626}
  button.active{background:#ffedd5;border-color:var(--primary);color:var(--primary-h)}
  .col{display:flex;flex-direction:column;gap:14px}
  .ptz-wrap{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
  .dpad{display:grid;grid-template-columns:repeat(3,46px);grid-template-rows:repeat(3,42px);gap:6px}
  .dpad button{justify-content:center;padding:0;font-size:16px}
  .dpad .center{background:var(--panel2);border-style:dashed;color:var(--primary);font-size:11px;cursor:default}
  .row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;background:var(--panel2);border:1px solid var(--border);border-radius:10px;margin-bottom:8px}
  .row:last-child{margin-bottom:0}
  .row-info{display:flex;flex-direction:column;gap:2px}
  .row-title{font-size:13px;font-weight:600;color:#0f172a}
  .row-sub{font-size:11.5px;color:var(--muted)}
  .seg{display:inline-flex;background:var(--panel2);border:1px solid var(--border);border-radius:8px;padding:2px;gap:2px}
  .seg button{border:none;background:transparent;padding:5px 10px;font-size:12px;border-radius:6px;color:var(--muted)}
  .seg button.active{background:var(--primary);color:#fff}
  .switch{position:relative;width:42px;height:24px;flex-shrink:0}
  .switch input{opacity:0;width:0;height:0}
  .slider{position:absolute;inset:0;background:#cbd5e1;border-radius:999px;cursor:pointer;transition:.2s}
  .slider:before{content:"";position:absolute;height:18px;width:18px;left:3px;bottom:3px;background:#fff;border-radius:50%;transition:.2s;box-shadow:0 1px 3px rgba(0,0,0,.2)}
  .switch input:checked+.slider{background:var(--primary)}
  .switch input:checked+.slider:before{transform:translateX(18px)}
  .rec-list{max-height:230px;overflow:auto;display:flex;flex-direction:column;gap:6px}
  .rec-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;background:var(--panel2);border:1px solid var(--border);border-radius:8px;font-size:12.5px}
  .rec-item a{color:var(--primary-h);font-weight:600;text-decoration:none;word-break:break-all}
  .toast{font-size:12px;color:var(--muted);margin-top:8px;min-height:18px;word-break:break-word;display:flex;align-items:center;gap:8px}
  .spin{width:14px;height:14px;border:2px solid var(--border);border-top-color:var(--primary);border-radius:50%;animation:sp .7s linear infinite;display:none;flex-shrink:0}
  .spin.show{display:inline-block}
  @keyframes sp{to{transform:rotate(360deg)}}
  .busy{opacity:.6;pointer-events:none}
  .pill{font-size:11px;padding:2px 8px;border-radius:999px;background:var(--panel2);border:1px solid var(--border);color:var(--primary-h);font-weight:600}
  .pill.ok{color:#15803d;border-color:#bbf7d0;background:#f0fdf4}
  .modal{position:fixed;inset:0;background:rgba(15,23,42,.65);display:none;align-items:center;justify-content:center;padding:20px;z-index:50}
  .modal.open{display:flex}
  .modal-card{background:var(--panel);border:1px solid var(--border);border-radius:14px;max-width:780px;width:100%;padding:14px}
  .modal-card video,.modal-card img{width:100%;max-height:70vh;border-radius:10px;background:#000}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">
      <div id="conn-dot" class="dot"></div>
      <div>
        <h1 id="cam-title">Tapo Camera Console</h1>
        <div class="sub" id="cam-sub">Đang kết nối trạng thái camera...</div>
      </div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button onclick="discoverLAN()">Dò camera LAN</button>
      <button onclick="loadAll()">Làm mới</button>
    </div>
  </header>

  <div id="fall-alert" class="alert-bar">⚠️ CẢNH BÁO TÉ NGÃ VỪA ĐƯỢC PHÁT HIỆN!</div>
  <div id="audio-alert" class="alert-bar" style="border-color:var(--warn);background:#fffbeb;color:#b45309">📢 PHÁT HIỆN ÂM THANH BẤT THƯỜNG: <span id="audio-alert-txt"></span></div>

  <div class="grid">
    <div class="col">
      <div class="card">
        <div class="card-title">
          <span>Luồng trực tiếp (Live MJPEG)</span>
          <span class="pill ok" id="stream-badge">25 FPS</span>
        </div>
        <div class="video-box" id="video-box">
          <img id="live-img" src="/live.mjpg" onerror="setTimeout(()=>reloadStream(),3000)" alt="Camera đang kết nối">
          <div class="live-pill"><i></i> LIVE</div>
        </div>
        <div class="toolbar">
          <a class="btn" href="/snapshot.jpg" target="_blank">📸 Chụp ảnh JPEG</a>
          <button class="primary" onclick="record30s()">⏺ Ghi 30 giây MP4</button>
          <button id="btn-overlay" onclick="toggleOverlay()">🦴 Khung xương AI</button>
          <button onclick="toggleFS()">⛶ Toàn màn hình</button>
        </div>
        <div class="toast"><span id="spinner" class="spin"></span><span id="status">Sẵn sàng.</span></div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>Bản ghi & Bằng chứng cục bộ</span>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="pill" id="rec-count">0 tệp</span>
            <button class="danger" style="padding:4px 10px;font-size:12px" onclick="clearAllFiles()">Xóa tất cả</button>
          </div>
        </div>
        <div class="rec-list" id="files"><div class="sub">Đang tải...</div></div>
      </div>
    </div>

    <div class="col">
      <div class="card">
        <div class="card-title">
          <span>Điều khiển góc quay (PTZ)</span>
          <div class="seg">
            <button id="step-10" class="active" onclick="setStep(10)">Bước nhỏ</button>
            <button id="step-25" onclick="setStep(25)">Bước lớn</button>
          </div>
        </div>
        <div class="ptz-wrap">
          <div class="dpad">
            <div></div><button onclick="movePTZ(0,1)" title="Lên">▲</button><div></div>
            <button onclick="movePTZ(-1,0)" title="Trái">◀</button><button class="center" disabled>PTZ</button><button onclick="movePTZ(1,0)" title="Phải">▶</button>
            <div></div><button onclick="movePTZ(0,-1)" title="Xuống">▼</button><div></div>
          </div>
          <div style="flex:1;min-width:170px">
            <div class="row" style="margin-bottom:8px">
              <div class="row-info"><span class="row-title">Chế độ ngày / đêm</span><span class="row-sub">Hồng ngoại (IR)</span></div>
            </div>
            <div class="seg" style="width:100%;display:flex">
              <button id="vm-auto" style="flex:1" onclick="setVideoMode('auto')">Auto</button>
              <button id="vm-day" style="flex:1" onclick="setVideoMode('day')">Ngày</button>
              <button id="vm-night" style="flex:1" onclick="setVideoMode('night')">Đêm</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-title">
          <span>Đàm thoại & Loa camera</span>
          <span class="pill" id="intercom-badge">Đang tắt</span>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px">
          <button id="btn-listen" onclick="startIntercom('listen')">🎧 Nghe loa</button>
          <button id="btn-talk" class="primary" onclick="startIntercom('talk')">🎙️ Đàm thoại 2 chiều</button>
          <button id="btn-stop-ic" class="danger" onclick="stopIntercom()" style="display:none">🔇 Tắt</button>
        </div>
        <div class="row">
          <div class="row-info">
            <span class="row-title">Test âm thanh loa</span>
            <span class="row-sub">Âm lượng: <strong id="vol-label">80%</strong></span>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <input type="range" id="spk-vol" min="10" max="100" step="5" value="80" oninput="$('vol-label').textContent=this.value+'%'" style="width:90px;accent-color:var(--primary)">
            <button onclick="testSpeaker(this)">🔊 Test loa</button>
          </div>
        </div>
        <audio id="remote-audio" autoplay playsinline style="display:none"></audio>
      </div>

      <div class="card">
        <div class="card-title"><span>AI & Cài đặt Camera</span></div>

        <div class="row">
          <div class="row-info">
            <span class="row-title">Nhận diện té ngã (YOLO-Pose)</span>
            <span class="row-sub" id="fall-sub">Đang kiểm tra...</span>
          </div>
          <label class="switch"><input type="checkbox" id="sw-fall" onchange="toggleFall(this.checked)"><span class="slider"></span></label>
        </div>

        <div class="row">
          <div class="row-info">
            <span class="row-title">Phát hiện âm thanh (YAMNet)</span>
            <span class="row-sub" id="audio-sub">Đang kiểm tra...</span>
          </div>
          <label class="switch"><input type="checkbox" id="sw-audio" onchange="toggleAudio(this.checked)"><span class="slider"></span></label>
        </div>

        <div class="row">
          <div class="row-info">
            <span class="row-title">Chất lượng luồng phát</span>
            <span class="row-sub">Độ phân giải Live MJPEG</span>
          </div>
          <div class="seg">
            <button id="q-auto" class="active" onclick="setQuality('auto')">Auto</button>
            <button id="q-720p" onclick="setQuality('720p')">720p</button>
            <button id="q-1080p" onclick="setQuality('1080p')">1080p</button>
          </div>
        </div>

        <div class="row">
          <div class="row-info">
            <span class="row-title">Tốc độ khung hình (FPS)</span>
            <span class="row-sub">Luồng xem & Tần suất AI</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <select id="stream-fps" onchange="setStreamFps(this.value)" title="FPS luồng xem" style="background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:4px 7px;font-size:12px">
              <option value="15">Xem: 15 FPS</option>
              <option value="20">Xem: 20 FPS</option>
              <option value="25" selected>Xem: 25 FPS</option>
            </select>
            <select id="ai-fps" onchange="setAiFps(this.value)" title="FPS AI té ngã" style="background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:7px;padding:4px 7px;font-size:12px">
              <option value="2">AI: 2 FPS</option>
              <option value="5">AI: 5 FPS</option>
              <option value="10">AI: 10 FPS</option>
              <option value="15">AI: 15 FPS</option>
              <option value="25" selected>AI: 25 FPS</option>
            </select>
          </div>
        </div>

        <div class="row">
          <div class="row-info">
            <span class="row-title">Theo dõi chuyển động (Auto-Tracking)</span>
            <span class="row-sub" id="tracking-sub">Tự động xoay camera bám theo người</span>
          </div>
          <label class="switch"><input type="checkbox" id="sw-tracking" onchange="toggleTracking(this.checked)"><span class="slider"></span></label>
        </div>

        <div class="row">
          <div class="row-info">
            <span class="row-title">Chế độ riêng tư (Che ống kính)</span>
            <span class="row-sub">Tạm ẩn hình ảnh & tắt luồng</span>
          </div>
          <label class="switch"><input type="checkbox" id="sw-privacy" onchange="togglePrivacy(this.checked)"><span class="slider"></span></label>
        </div>
      </div>
    </div>
  </div>
</div>

<div class="modal" id="preview-modal" onclick="if(event.target===this)closeModal()">
  <div class="modal-card">
    <div class="card-title"><span id="modal-title">Xem trước</span><button onclick="closeModal()">Đóng</button></div>
    <div id="modal-body"></div>
  </div>
</div>

<script>
let ptzStep = 10, overlayOn = false, streamQuality = "auto", streamFps = 25;
const $ = id => document.getElementById(id);
function setToast(msg, loading=false){
  $("status").textContent = msg;
  $("spinner").classList.toggle("show", Boolean(loading));
}
async function api(path, opts){
  const r = await fetch(path, opts);
  if(!r.ok) throw new Error(await r.text());
  return r.json();
}
async function post(path, body, label="Đang áp dụng cấu hình..."){
  const active = document.activeElement;
  if(active && active.tagName==="BUTTON" || active?.tagName==="SELECT" || active?.tagName==="INPUT") active.classList.add("busy");
  setToast(label, true);
  try{
    const d = await api(path, {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)});
    setToast("Đã áp dụng: " + JSON.stringify(d), false);
    return d;
  }catch(e){
    setToast("Lỗi: " + e.message, false);
  }finally{
    if(active) active.classList.remove("busy");
  }
}
function setStep(s){
  ptzStep = s;
  $("step-10").classList.toggle("active", s===10);
  $("step-25").classList.toggle("active", s===25);
}
function movePTZ(dx, dy){ post("/ptz", {x: dx*ptzStep, y: dy*ptzStep}); }
function reloadStream(label){
  const u = new URL("/live.mjpg", window.location.origin);
  if(overlayOn) u.searchParams.set("overlay", "1");
  u.searchParams.set("quality", streamQuality);
  u.searchParams.set("fps", String(streamFps));
  u.searchParams.set("t", Date.now());
  if(label) setToast(label, true);
  const img = $("live-img");
  img.onload = () => { if(label) setToast("Đã áp dụng: " + streamQuality.toUpperCase() + " • " + streamFps + " FPS", false); };
  img.src = u.pathname + u.search;
  $("stream-badge").textContent = streamFps + " FPS • " + streamQuality.toUpperCase();
}
function setQuality(q){
  streamQuality = q;
  ["auto","720p","1080p"].forEach(x => $("q-"+x).classList.toggle("active", x===q));
  reloadStream("Đang chuyển chất lượng " + q.toUpperCase() + "...");
}
function setStreamFps(v){
  streamFps = Number(v) || 25;
  reloadStream("Đang chuyển sang " + streamFps + " FPS...");
}
async function setAiFps(v){
  const fps = Number(v) || 5;
  await post("/stream-settings", {ai_fps: fps});
}
function toggleOverlay(){
  overlayOn = !overlayOn;
  $("btn-overlay").classList.toggle("active", overlayOn);
  reloadStream();
}
function toggleFS(){
  const el = $("video-box");
  if(!document.fullscreenElement) el.requestFullscreen?.(); else document.exitFullscreen?.();
}
async function record30s(){
  setToast("Đang gửi lệnh ghi 30 giây MP4...");
  await post("/recordings", {seconds: 30});
  setTimeout(refreshRecordings, 1500);
}
async function toggleFall(enabled){ await post("/fall-detection", {enabled}); checkAI(); }
async function toggleAudio(enabled){ await post("/audio-detection", {enabled}); checkAI(); }
async function togglePrivacy(enabled){ await post("/privacy", {enabled}); }
async function toggleTracking(enabled){
  const sw = $("sw-tracking");
  sw.disabled = true;
  $("tracking-sub").textContent = "Đang cập nhật...";
  try{
    const r = await post("/motion", {enabled});
    const on = (r?.result?.enabled ?? (enabled ? "on" : "off")) === "on";
    sw.checked = on;
    $("tracking-sub").textContent = on ? "Đang bật bám theo người" : "Đã tắt";
  }catch(e){
    sw.checked = !enabled;
    $("tracking-sub").textContent = "Lỗi cập nhật";
  }finally{
    sw.disabled = false;
  }
}
async function setVideoMode(mode){
  await post("/video-mode", {mode});
  ["auto","day","night"].forEach(m => $("vm-"+m).classList.toggle("active", m===mode));
}
async function discoverLAN(){
  setToast("Đang dò camera RTSP trong mạng LAN...", true);
  try{
    const d = await api("/discover");
    setToast("Kết quả dò LAN: " + JSON.stringify(d.found || d), false);
  }catch(e){ setToast("Lỗi dò LAN: " + e.message, false); }
}
async function checkStatus(){
  try{
    const s = await api("/status");
    const online = Boolean(s.connected ?? s.ok ?? true);
    $("conn-dot").classList.toggle("off", !online);
    $("cam-sub").textContent = (s.source ? "Nguồn: " + s.source + " • " : "") + (online ? "Trực tuyến" : "Mất kết nối");
    if (typeof s.fps === "number") {
      $("stream-badge").textContent = s.fps.toFixed(1) + " FPS • " + streamQuality.toUpperCase();
    }
  }catch(e){
    $("conn-dot").classList.add("off");
    $("cam-sub").textContent = "Không đọc được trạng thái";
  }
}
async function checkAI(){
  try{
    const f = await api("/fall-detection");
    $("sw-fall").checked = Boolean(f.enabled);
    $("fall-sub").textContent = (f.enabled ? "Đang bật" : "Đã tắt") + " • Đã phát hiện: " + (f.fall_count || 0) + " lần";
    $("fall-alert").classList.toggle("show", Boolean(f.detected));
  }catch(e){}
  try{
    const a = await api("/audio-detection");
    $("sw-audio").checked = Boolean(a.enabled);
    const cls = a.last_class ? `Gần nhất: ${a.last_class}` : (a.enabled ? "Đang lắng nghe" : "Đã tắt");
    $("audio-sub").textContent = cls + " (" + (a.event_count || 0) + " sự kiện)";
    $("audio-alert").classList.toggle("show", Boolean(a.detected));
    if(a.last_class) $("audio-alert-txt").textContent = a.last_class;
  }catch(e){}
}
async function loadTapoSettings(){
  try{
    const ss = await api("/stream-settings");
    if(ss.ai_fps){
      const el = $("ai-fps");
      if(![...el.options].some(o => Number(o.value)===Number(ss.ai_fps))){
        el.add(new Option("AI: " + ss.ai_fps + " FPS", String(ss.ai_fps)));
      }
      el.value = String(ss.ai_fps);
    }
  }catch(e){}
  try{
    const vm = await api("/video-mode");
    ["auto","day","night"].forEach(m => $("vm-"+m).classList.toggle("active", m===vm.mode));
  }catch(e){}
  try{
    const p = await api("/privacy");
    const en = p?.result?.enabled ?? p?.enabled;
    $("sw-privacy").checked = en === true || en === "on";
  }catch(e){}
  try{
    const m = await api("/motion");
    const en = m?.result?.enabled ?? m?.enabled;
    const on = en === true || en === "on";
    $("sw-tracking").checked = on;
    $("tracking-sub").textContent = on ? "Đang bật bám theo người" : "Đã tắt";
  }catch(e){}
}
async function refreshRecordings(){
  try{
    const d = await api("/recordings");
    const files = d.files || [];
    $("rec-count").textContent = files.length + " tệp";
    const box = $("files");
    if(!files.length){ box.innerHTML = '<div class="sub">Chưa có bản ghi cục bộ.</div>'; return; }
    box.replaceChildren(...files.map(f => {
      const row = document.createElement("div"); row.className = "rec-item";
      const a = document.createElement("a"); a.href = "/recordings/" + f; a.textContent = f; a.target = "_blank";
      const actions = document.createElement("div"); actions.style.cssText = "display:flex;gap:6px;flex-shrink:0";
      const btn = document.createElement("button"); btn.textContent = "Xem"; btn.style.padding = "4px 10px";
      btn.onclick = () => openPreview(f);
      const del = document.createElement("button"); del.textContent = "Xóa"; del.className = "danger"; del.style.padding = "4px 10px";
      del.onclick = () => deleteFile(f, del);
      actions.append(btn, del);
      row.append(a, actions);
      return row;
    }));
  }catch(e){}
}
async function deleteFile(f, btn){
  if(!confirm("Xóa tệp " + f + "?")) return;
  if(btn) btn.classList.add("busy");
  setToast("Đang xóa " + f + "...", true);
  try{
    await api("/recordings/" + encodeURIComponent(f), {method:"DELETE"});
    setToast("Đã xóa: " + f, false);
    refreshRecordings();
  }catch(e){
    setToast("Lỗi xóa tệp: " + e.message, false);
  }finally{
    if(btn) btn.classList.remove("busy");
  }
}
async function clearAllFiles(){
  if(!confirm("Xóa toàn bộ bản ghi & bằng chứng cục bộ?")) return;
  setToast("Đang xóa toàn bộ bản ghi...", true);
  try{
    const d = await api("/recordings", {method:"DELETE"});
    setToast("Đã xóa " + (d.deleted_count || 0) + " tệp.", false);
    refreshRecordings();
  }catch(e){
    setToast("Lỗi xóa: " + e.message, false);
  }
}
function openPreview(f){
  $("modal-title").textContent = f;
  const url = "/recordings/" + f;
  $("modal-body").innerHTML = f.endsWith(".jpg")
    ? `<img src="${url}">`
    : `<video src="${url}" controls autoplay playsinline></video>`;
  $("preview-modal").classList.add("open");
}
function closeModal(){ $("preview-modal").classList.remove("open"); $("modal-body").innerHTML = ""; }
let icPc = null, icStream = null;
async function startIntercom(mode){
  stopIntercom(true);
  setToast(mode==="talk" ? "Đang kết nối đàm thoại 2 chiều..." : "Đang kết nối nghe âm thanh...", true);
  try{
    const pc = new RTCPeerConnection({iceServers:[]});
    icPc = pc;
    pc.ontrack = ev => {
      const a = $("remote-audio");
      a.srcObject = ev.streams[0] || new MediaStream([ev.track]);
      a.muted = false;
      a.play?.().catch(()=>{});
    };
    if(mode==="talk"){
      icStream = await navigator.mediaDevices.getUserMedia({audio:true});
      icStream.getTracks().forEach(t => pc.addTrack(t, icStream));
    }else{
      pc.addTransceiver("audio", {direction:"recvonly"});
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await new Promise(res => {
      if(pc.iceGatheringState==="complete") return res();
      const t = setTimeout(res, 1500);
      pc.onicegatheringstatechange = () => { if(pc.iceGatheringState==="complete"){ clearTimeout(t); res(); } };
    });
    const srcParam = mode==="talk" ? "tapo_intercom" : "tapo_listen";
    const r = await fetch("/api/webrtc?src=" + srcParam, {
      method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({type:"offer", sdp: pc.localDescription.sdp})
    });
    if(!r.ok) throw new Error(await r.text());
    const ans = await r.json();
    await pc.setRemoteDescription(ans);
    $("intercom-badge").textContent = mode==="talk" ? "Đang nói (2 chiều)" : "Đang nghe";
    $("intercom-badge").classList.add("ok");
    $("btn-stop-ic").style.display = "inline-flex";
    setToast(mode==="talk" ? "Đã bật đàm thoại 2 chiều." : "Đang nghe âm thanh từ camera.", false);
  }catch(e){
    stopIntercom(true);
    setToast("Lỗi đàm thoại: " + e.message, false);
  }
}
function stopIntercom(silent=false){
  if(icStream){ icStream.getTracks().forEach(t => t.stop()); icStream = null; }
  if(icPc){ icPc.close(); icPc = null; }
  $("remote-audio").srcObject = null;
  $("intercom-badge").textContent = "Đang tắt";
  $("intercom-badge").classList.remove("ok");
  $("btn-stop-ic").style.display = "none";
  if(!silent) setToast("Đã tắt đàm thoại.", false);
}
async function testSpeaker(btn){
  const vol = Number($("spk-vol").value) || 80;
  if(btn) btn.classList.add("busy");
  setToast("Đang phát âm thanh test ra loa camera (" + vol + "%)...", true);
  try{
    const d = await api("/speaker/test", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({volume: vol})});
    setToast("Đã phát âm thanh test ra loa (" + (d.volume ?? vol) + "%).", false);
  }catch(e){
    setToast("Lỗi test loa: " + e.message, false);
  }finally{
    if(btn) btn.classList.remove("busy");
  }
}
function loadAll(){ checkStatus(); checkAI(); loadTapoSettings(); refreshRecordings(); }
loadAll();
setInterval(checkAI, 3000);
setInterval(refreshRecordings, 5000);
</script>
</body>
</html>"""
