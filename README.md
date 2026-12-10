# CrewDeck

CrewDeck là ứng dụng desktop Windows dùng **Tauri v2 + Rust** và cảnh văn phòng 3D **Three.js** (bối cảnh Saigon Marina IFC) trong WebView2 để theo dõi các AI agent và repo Git trên máy. Bạn có thể xem agent nào vừa hoạt động, model và phiên nào đang chạy, tệp nào được đọc/sửa, phần code thay đổi và nguồn phát hiện thay đổi đó. Khi kênh trò chuyện đã kết nối, bạn có thể gửi chỉ dẫn thật cho agent ngay từ CrewDeck.

## Tải nhanh bản chạy sẵn (GitHub Releases)

Nếu bạn chỉ muốn tải về cài và dùng thử trên Windows 10/11 (không cần tự cài Node.js hay Rust):

1. Mở mục [**Releases trên GitHub**](https://github.com/mm4you/crew-deck/releases).
2. Tải **bộ cài Windows** (`CrewDeck-*-win-x64-setup.exe`) hoặc **bản portable** (`CrewDeck-*-win-x64-portable.zip`, giải nén rồi chạy `CrewDeck.exe`).
3. Bộ cài / gói portable đã đóng gói kèm sẵn runtime **Node.js** chạy ẩn và **Microsoft Edge WebView2** (có sẵn trên Windows 11).

> Lưu ý: Đây là bản **preview** đang được hoàn thiện tuần tự theo [`CHECKLIST.md`](CHECKLIST.md). Bản phân phối chuẩn sẽ chuyển backend hẳn sang Rust và tối ưu RAM (< 1.000 MB) ở các mục `G`–`H`.

## Trạng thái dự án hiện tại

Bản hiện có gồm cửa sổ desktop Tauri (`crewdeck.exe`) tải giao diện Three.js trong WebView2 từ backend Node.js cục bộ (`node monitor.mjs` ở cổng `5186`). Toàn bộ lộ trình hoàn thiện và nghiệm thu được theo dõi trong [`CHECKLIST.md`](CHECKLIST.md).

- **Đã hoàn thiện & kiểm chứng:**
  - **Vỏ desktop & điều hướng (`A1`, `A2`, `A3`, `A4`):** rail trái điều khiển duy nhất, thanh camera đáy khung 3D, dock phải với dải KPI không cuộn ngang, thanh tiêu đề 36 px chuẩn desktop (đã biên dịch và kiểm thử thu nhỏ / phóng to / khôi phục / đóng thật trên `crewdeck.exe` v2 với Rust `1.100.1` + VS Build Tools 2022).
  - **Thiết lập lần đầu (`A5`):** đặt tên giám đốc có bảng xem trước gắn thẻ nhân vật & bảng tên phòng, chọn mục tiêu với 3 thẻ (`Repo trên máy`, `Agent`, `Phiên làm việc`), cho kết nối agent trước khi thêm repo và chọn thư mục qua hộp thoại hệ điều hành.
  - **Nhật ký, bảng LED & trình xem diff (`A7`, `A8`):** theo dõi sự kiện hệ thống tệp, Git diff và log agent theo thời gian thực; tách nguồn `Agent báo`, `Git phát hiện · chưa xác định agent` và `Hệ thống tệp · chưa xác định tác nhân`; chặn đọc `.env`/khóa bí mật.
  - **Trò chuyện & khung thiết bị (`A16`, phần khung `A15`):** mở chat từ bảng **Agent**, điện thoại cá nhân (`P`, khung máy dọc) và máy tính tại bàn giám đốc (`M`, màn hình ngang có chân đế), giữ chung phiên khi chuyển qua lại; đã hỗ trợ 5 nền tảng (`Codex`, `Claude Code`, `Antigravity`, `OpenCode`, `Hermes Agent`) với chọn **Kênh** (`App Server / Gateway HTTP` hoặc `CLI`) và **Phiên** (`Phiên mới` hoặc `Tiếp tục phiên đang theo dõi`).
  - **Nhân vật giám đốc (`B1`):** mô hình nhân vật mặc vest thay cho robot `Xbot`.
- **Đang tiếp tục theo thứ tự checklist:**
  - Giao diện **Cài đặt (`A6`)** gồm cấu hình đồ họa, bốn trạng thái toàn panel (`A9`), truy cập bàn phím/DPI/nhãn 3D/Việt hóa (`A10–A14`), kiểm thử lượt chat thật cho 4 kênh còn lại của `A15`.
  - Hoàn thiện nhân vật, tư thế ngồi/gõ phím/pha cà phê/chơi game và né vật cản (`B2–B20`).
  - Chi tiết nội thất, phòng họp có rèm/nắng, khu pantry/TV phòng nghỉ (`C`) và ngoại cảnh sông Sài Gòn – cầu Ba Son – Thủ Thiêm (`D`).
  - Tối ưu hiệu năng & ngân sách **RAM toàn bộ cây tiến trình ≤ 1.000 MB** cho máy 4 nhân, 8 GB RAM, GPU tích hợp (`G`), chuyển hẳn backend sang Rust (`H1–H2`), đóng gói bộ cài Windows/Microsoft Store/macOS (`H3–H9`) và nghiệm thu tổng thể (`F`).

## Chạy thử trên Windows

### 1. Khởi động backend cục bộ (Node.js)

Cần PowerShell, Git trên `PATH`, Node.js và npm. Khuyến nghị **Node.js 22.14.0** để sử dụng SQLite tích hợp (`node:sqlite`).

```powershell
git clone https://github.com/mm4you/crew-deck.git
Set-Location crew-deck
npm ci
node monitor.mjs
```

Giữ terminal chạy và mở [http://localhost:5186/](http://localhost:5186/). Terminal in `CrewDeck · http://localhost:5186` cùng chế độ lưu trữ (`sqlite` hoặc `json`). Nhấn `Ctrl+C` để dừng server.

### 2. Mở cửa sổ desktop Tauri

Cần thêm:
- **Rust toolchain MSVC** (`rustup` + `cargo` + `rustc`).
- **Visual Studio Build Tools 2022** với workload **Desktop development with C++** (`MSVC v143` + `Windows 10/11 SDK`).
- **Microsoft Edge WebView2 Runtime** (có sẵn trên Windows 11).

Tham khảo [Điều kiện chạy Tauri trên Windows](https://v2.tauri.app/start/prerequisites/#windows). Nếu ổ `C:` ít dung lượng, bạn có thể cài Rust (`RUSTUP_HOME`, `CARGO_HOME`) và VS Build Tools sang ổ `E:`.

Giữ `node monitor.mjs` đang chạy ở cổng **5186**, sau đó mở một PowerShell khác tại thư mục gốc của repo:

```powershell
cargo run --locked --manifest-path src-tauri/Cargo.toml
```

Hoặc build nhị phân debug rồi chạy trực tiếp:

```powershell
cargo build --locked --manifest-path src-tauri/Cargo.toml
.\src-tauri\target\debug\crewdeck.exe
```

Cửa sổ **CrewDeck** dùng thanh tiêu đề 36 px có vùng kéo, thu nhỏ, phóng to/khôi phục và đóng cửa sổ thật qua Tauri IPC, cùng hộp thoại chọn thư mục gốc của Windows (`src-tauri/src/lib.rs` / `monitor.mjs`). Cấu hình đóng gói bản phân phối sẽ bật lại ở mục `H`.

## Thiết lập văn phòng và theo dõi mục tiêu

1. **Đặt tên giám đốc.** Tên hiển thị ngay ở thẻ nhân vật và bảng tên phòng tầng trên (cập nhật trực tiếp trong khung xem trước). Có thể chọn **Vào văn phòng ngay** và thêm mục tiêu sau.
2. **Thêm repo trên máy.** Chọn **Thêm mục tiêu → Repo trên máy**, bấm **Chọn thư mục** để mở hộp thoại hệ điều hành (hoặc dán đường dẫn repo Git cục bộ, ví dụ `E:\DuAn\ung-dung`), rồi bấm **Kiểm tra & Thêm repo**. URL GitHub cần được clone xuống máy trước.
3. **Thêm agent hoặc phiên làm việc.** Chọn thẻ **Agent** để theo dõi nguồn log (đã hỗ trợ Codex, Antigravity, Claude Code, OpenCode), hoặc thẻ **Phiên làm việc** để ghim cố định một mã phiên. Có thể kết nối agent trước khi thêm repo.
4. **Gắn repo & lọc phạm vi.** Trong bảng **Agent** hoặc **Cài đặt → Mục tiêu**, gắn repo tương ứng để đối chiếu hoạt động agent với thay đổi Git. Bộ chọn trên thanh tiêu đề chuyển nhanh giữa Tổng quan, từng Repo, Agent hoặc Phiên.

### Thử nhanh bằng một repo riêng

Tạo repo thử ngay trong thư mục gốc CrewDeck (đã được `.gitignore` loại trừ):

```powershell
git init test-repos/sandbox-repo
Resolve-Path test-repos/sandbox-repo
```

Sau khi thêm đường dẫn được in ra vào CrewDeck, thử tạo một thay đổi:

```powershell
Add-Content test-repos/sandbox-repo/crewdeck-demo.txt 'Thay đổi thử trong CrewDeck'
```

Mở **Bảng LED và Diff** (hoặc **Nhật ký**), chọn tệp vừa tạo và bấm **Xem diff** để kiểm tra.

## Điều khiển và tương tác trong cảnh 3D

| Thao tác | Điều khiển |
| --- | --- |
| Đi bộ | `W` `A` `S` `D`, phím mũi tên hoặc bấm lên sàn |
| Xoay và thu phóng góc nhìn | Kéo chuột và cuộn bánh xe |
| Tương tác với người hoặc đồ vật ở gần | `E` hoặc bấm gợi ý trong cảnh |
| Đổi góc nhìn | `1` đến `5`, hoặc thanh camera dưới khung 3D (Cửa vào, Khu agent, Phòng giám đốc, Bảng LED, Cầu Ba Son) |
| Trò chuyện bằng điện thoại | `P` hoặc nút **Điện thoại** (khung điện thoại dọc) |
| Trò chuyện bằng máy tính giám đốc | Đến cạnh bàn giám đốc, nhấn `M` hoặc bấm **Máy tính** (khung màn hình ngang có chân đế) |
| Mở Cài đặt | `Ctrl+,` |

Xem nhanh trong **Cài đặt → Phím & điều khiển**. Điện thoại (`P`) và máy tính (`M`) dùng chung một phiên trò chuyện và có nút chuyển đổi trực tiếp giữa hai khung thiết bị.

## Kết nối và theo dõi agent

Đọc log cục bộ không cần API key. Khởi chạy agent gốc để tạo dữ liệu phiên, rồi vào bảng **Agent → Kiểm tra kết nối** và mở phần chi tiết phiên để xem đường dẫn CrewDeck đang đọc (`~` là thư mục người dùng Windows).

| Nền tảng | Nguồn theo dõi mặc định | Dữ liệu đọc được khi nguồn có ghi |
| --- | --- | --- |
| **Codex** | `~/.codex/sessions/**/rollout-*.jsonl` | Phiên, model, thư mục làm việc (`cwd`), trạng thái lượt chạy, lệnh và thao tác tệp |
| **Antigravity** | `~/.gemini/antigravity/brain/`, `~/.gemini/antigravity-cli/brain/` hoặc `~/.gemini/antigravity-ide/brain/` (`.system_generated/logs/transcript.jsonl`) | Phiên, model, trạng thái, thao tác tệp, lệnh, trình duyệt và artifact |
| **Claude Code** | `~/.claude/sessions/*.json` và `~/.claude/projects/**/*.jsonl` | Phiên, model, thư mục làm việc, trạng thái và sự kiện công cụ |
| **OpenCode** | `~/.local/share/opencode/opencode.db` (hoặc `%APPDATA%\opencode\opencode.db`, đọc SQLite chỉ đọc) | Phiên, model, thư mục làm việc, trạng thái và thao tác tệp/lệnh |
| **Hermes Agent** | Chưa có bộ đọc log trong bản này | Hỗ trợ kênh trò chuyện qua Gateway HTTP / CLI |

Quy ước trung thực trạng thái:
- Chỉ hiện rảnh/đang làm việc khi nguồn log xác nhận rõ.
- **Hoạt động gần nhất**: nguồn chỉ cung cấp được mốc sự kiện cuối.
- **Chưa có tín hiệu**: chưa nhận được dữ liệu từ nguồn hoặc chưa có phiên phù hợp.

### Đọc nhật ký và mở diff

- **Agent báo**: sự kiện trích từ log của agent (tách riêng thao tác đọc, sửa tệp và chạy lệnh).
- **Git phát hiện · chưa xác định agent**: Git thấy thay đổi trong worktree nhưng chưa đối chiếu được với báo cáo sửa tệp của agent nào.
- **Hệ thống tệp · chưa xác định tác nhân**: bộ theo dõi tệp Windows thấy lần lưu hoặc xóa tệp trong repo trước khi hoặc kể cả khi tệp quay về đúng `HEAD`.

Sự kiện chỉ đọc tệp chỉ hiển thị đường dẫn và không mở diff. Trình xem diff hiển thị riêng cho tệp nhị phân, tệp vượt giới hạn xem trước (`40 KB`) và chặn các tệp nhạy cảm (`.env`, khóa riêng…).

## Gửi chỉ dẫn cho agent

Mở từ **Agent → Trò chuyện**, phím `P` (điện thoại) hoặc `M` (máy tính bàn giám đốc). Trong giao diện kết nối chọn đủ 4 mục: **Nguồn agent**, **Kênh**, **Repo** và **Phiên** (`Phiên mới trong CrewDeck` hoặc `Tiếp tục phiên đang theo dõi`), rồi bấm **Mở trò chuyện**.

| Nguồn agent | Kênh hỗ trợ trong CrewDeck | Cơ chế theo chế độ phiên | Trạng thái kiểm thử hiện tại |
| --- | --- | --- | --- |
| **Codex** | `App Server` & `CLI` | `App Server`: `codex app-server` (mới) hoặc proxy nối phiên đang theo dõi<br>`CLI`: `codex exec` / `codex exec resume` | Tự tìm `codex.exe` từ `PATH`, `WindowsApps\OpenAI.Codex_*`, extension VS Code và `.codex`. Đã nhận phản hồi thật trong phiên CrewDeck; đã kiểm hợp đồng nối phiên, chen chỉ dẫn và dừng |
| **Claude Code** | `CLI` (`App Server` đánh dấu chưa hỗ trợ) | `CLI`: `claude` (mới) hoặc `--resume <sessionId>`. Ghi rõ Claude Desktop chưa mở giao thức App Server chính thức | Đã kiểm hợp đồng gửi & `--resume` bằng dữ liệu thử; chờ kiểm thử lượt chạy CLI thật |
| **Antigravity** | `App Server` & `CLI` | `App Server`: `ConversationService` (`CreateConversation` / `GetConversation`)<br>`CLI`: `agy` (hỗ trợ `--conversation`) | Đã nhận diện endpoint trong phiên Antigravity và kiểm hợp đồng bằng dữ liệu thử; chờ kiểm thử lượt chạy thật |
| **OpenCode** | `App Server` & `CLI` | `App Server`: `opencode run --attach <url>` nối tới `opencode serve`<br>`CLI`: `opencode run --format json --session` | Đã đọc được `opencode.db` thật trên máy (`CLI` sẵn sàng) và kiểm hợp đồng; chờ kiểm thử lượt chạy thật |
| **Hermes Agent** | `Gateway HTTP` & `CLI` | `Gateway HTTP`: header `X-Hermes-Session-Id`<br>`CLI`: `hermes chat --json --session` | Đã kiểm hợp đồng HTTP & CLI bằng dữ liệu thử; chờ gateway/CLI thật |

Lưu ý: Khi chọn **Tiếp tục phiên đang theo dõi**, nếu kênh điều khiển không xác nhận đúng mã phiên (ví dụ không có App Server proxy hoặc phiên chỉ đọc), CrewDeck báo lỗi và **không** tự nhảy sang phiên mới ngoài ý muốn.

## Cấu hình và biến môi trường

| Biến môi trường | Mặc định | Công dụng |
| --- | --- | --- |
| `ANTI_MONITOR_PORT` | `5186` | Cổng server Node.js cục bộ (`src-tauri` mặc định trỏ tới `5186`) |
| `CREWDECK_DATA_DIR` | `.crewdeck-data/` trong repo | Thư mục lưu `crewdeck.sqlite` (hoặc `crewdeck-store.json` dự phòng), mục tiêu, cài đặt và lịch sử |
| `CREWDECK_OPENCODE_URL` / `CREWDECK_OPENCODE_PORT` | Chưa đặt | Địa chỉ hoặc cổng trên `127.0.0.1` của `opencode serve` cho kênh `App Server` của OpenCode |
| `CREWDECK_HERMES_PORT` | `8642` | Cổng Hermes Gateway trên `127.0.0.1` |
| `CREWDECK_HERMES_TOKEN` | Chưa đặt | Token xác thực Hermes Gateway |
| `ANTIGRAVITY_LS_ADDRESS` / `ANTIGRAVITY_CSRF_TOKEN` | Từ môi trường Antigravity | Địa chỉ và token để kết nối kênh `App Server` (`ConversationService`) của Antigravity |
| `CREWDECK_<CMD>_BIN` | Tự tìm trên `PATH` & thư mục cài chuẩn | Đường dẫn tuyệt đối tới tệp `.exe` tùy chỉnh (`CREWDECK_CODEX_BIN`, `CREWDECK_CLAUDE_BIN`, `CREWDECK_AGY_BIN`, `CREWDECK_OPENCODE_BIN`, `CREWDECK_HERMES_BIN`) |
| `CREWDECK_VERIFY_URL` | `http://localhost:5186/` | URL mục tiêu cho các script trong `scripts/` |
| `CREWDECK_CDP_URL` | `http://127.0.0.1:9226` | Cổng Chrome DevTools Protocol cho bộ script kiểm thử UI/hiệu năng |

Dùng profile sạch để thử lại luồng thiết lập lần đầu mà không ảnh hưởng dữ liệu đang có:

```powershell
$env:CREWDECK_DATA_DIR = Join-Path (Get-Location) 'test-install/clean-profile'
node monitor.mjs
```

Backend dev chỉ lắng nghe trên `127.0.0.1` với kiểm tra `Host`/`Origin` và CSP chặt. Toàn bộ dữ liệu thử, ảnh chụp `renders/`, `.crewdeck-data/`, `test-install/`, `test-repos/` và `src-tauri/target/` đều nằm trong [`.gitignore`](.gitignore).

## Kiểm thử và phát triển

### Kiểm thử hợp đồng backend & connector (không cần mở trình duyệt)

```powershell
New-Item -ItemType Directory -Force -Path 'renders','test-install' | Out-Null
git init test-repos/sandbox-repo
$env:CREWDECK_DATA_DIR = Join-Path (Get-Location) 'test-install/clean-profile'
node monitor.mjs --once
node scripts/verify-monitoring.mjs
node scripts/verify-agent-chat.mjs
```

### Kiểm thử giao diện & thiết bị qua CDP

Mở một phiên Microsoft Edge riêng bật `--remote-debugging-port=9226` trỏ tới `http://localhost:5186/`, sau đó chạy lần lượt từng bài test trong `scripts/verify-characters.mjs`:

```powershell
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$edgeProfile = Join-Path (Get-Location) 'test-install/verify-edge'
& $edge "--user-data-dir=$edgeProfile" '--remote-debugging-port=9226' 'http://localhost:5186/'
```

```powershell
node scripts/verify-characters.mjs titlebar
node scripts/verify-characters.mjs onboarding
node scripts/verify-characters.mjs realtime
node scripts/verify-characters.mjs activity-diff
node scripts/verify-characters.mjs chat-ui
node scripts/verify-characters.mjs chat-devices
```

Ảnh kiểm chứng được xuất vào `renders/` (`final-*.png`, `verify-*.json`). Khi đo hiệu năng FPS / bộ nhớ, chạy `node scripts/perf-bench.mjs docs/perf-after.json` (mẫu trước tối ưu nằm ở [`docs/perf-before.json`](docs/perf-before.json)).

### Sơ đồ mã nguồn chính

| Thành phần | Vị trí |
| --- | --- |
| Giao diện, mục tiêu, nhật ký, diff, chat và titlebar | [`app.js`](app.js), [`index.html`](index.html), [`style.css`](style.css) |
| Cảnh 3D, camera, nhân vật và ngoại cảnh Saigon | [`office.js`](office.js), [`office-layout.js`](office-layout.js), [`office-characters.js`](office-characters.js), [`saigon.js`](saigon.js) |
| Dev server, SQLite store, Git diff, file watch & connectors (Codex, Antigravity, Claude Code, OpenCode) | [`monitor.mjs`](monitor.mjs), [`server/`](server/) |
| Gửi tin nhắn & điều phối tới 5 nền tảng agent | [`server/agent-chat.mjs`](server/agent-chat.mjs) |
| Cửa sổ desktop Tauri v2, quyền WebView2 & Rust host | [`src-tauri/`](src-tauri/) |
| Quy tắc làm việc & checklist nghiệm thu | [`AGENTS.md`](AGENTS.md), [`CHECKLIST.md`](CHECKLIST.md) |

## Xử lý lỗi thường gặp

| Triệu chứng | Cách kiểm tra |
| --- | --- |
| Không mở được văn phòng hoặc Tauri trắng màn hình | Kiểm tra `node monitor.mjs` còn chạy đúng cổng (`5186` với cấu hình `src-tauri/tauri.conf.json`) |
| Nút thu nhỏ / phóng to / đóng không phản hồi trong `crewdeck.exe` | Đảm bảo server đang chạy mã mới (CSP cho phép `ipc: http://ipc.localhost`) và build lại `cargo build --manifest-path src-tauri/Cargo.toml` với [`src-tauri/capabilities/titlebar.json`](src-tauri/capabilities/titlebar.json) |
| `EADDRINUSE` | Cổng `5186` đang có tiến trình CrewDeck khác chạy. Dùng lại tiến trình đó hoặc đặt `$env:ANTI_MONITOR_PORT = '5187'` trước khi chạy bản dev riêng |
| Thư mục Git không hợp lệ | Chọn thư mục chứa bản clone cục bộ (kiểm bằng `git -C 'E:\DuAn\ung-dung' rev-parse --show-toplevel`) |
| Agent chưa có tín hiệu | Khởi chạy một phiên trong công cụ gốc để tạo log/SQLite cục bộ, rồi bấm **Kiểm tra kết nối** |
| Không tìm thấy CLI hoặc kênh chat (`HTTP 404` / chưa sẵn sàng) | Kiểm tra `codex`/`claude`/`agy`/`opencode`/`hermes` trên `PATH` hoặc đặt `CREWDECK_*_BIN`, sau đó khởi động lại `node monitor.mjs`. Nếu gặp 404 ở phiên cũ sau khi restart server, đóng và mở lại chat |
