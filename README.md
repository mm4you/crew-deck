# CrewDeck

CrewDeck là ứng dụng desktop Windows để theo dõi AI agent và các repo Git trên máy trong một văn phòng 3D lấy bối cảnh Saigon Marina IFC. Bạn có thể xem agent nào vừa hoạt động, model và phiên nào đang được theo dõi, tệp nào được đọc hoặc sửa, phần code nào thay đổi và nguồn nào phát hiện thay đổi đó. Khi kênh trò chuyện đã kết nối, bạn có thể gửi chỉ dẫn thật cho agent từ CrewDeck.

**Trạng thái dự án.** Bản dành cho nhà phát triển gồm cửa sổ Tauri + Rust và giao diện Three.js chạy trong WebView2. Bản thử lấy dữ liệu từ backend Node.js cục bộ. Việc chuyển Git, bộ đọc log và kho lưu trữ sang Rust, bộ cài Windows, Microsoft Store và bản macOS đang nằm trong [checklist nghiệm thu](CHECKLIST.md).

## Chạy thử trên Windows

Cần PowerShell, Git trên `PATH`, Node.js và npm. Dùng Node.js **22.14.0** để chạy theo cấu hình đã kiểm tra với SQLite. Mở PowerShell ở thư mục bạn muốn lưu mã nguồn.

```powershell
git clone https://github.com/mm4you/crew-deck.git
Set-Location crew-deck
npm ci
node monitor.mjs
```

Giữ PowerShell đang chạy và mở [localhost:5186](http://localhost:5186/). Terminal in `CrewDeck · http://localhost:5186` và tên bộ lưu trữ. Lần đầu mở, app hiện màn thiết lập và ô đặt tên giám đốc. Dùng `Ctrl+C` trong terminal để dừng server.

### Mở cửa sổ desktop Tauri

Cần thêm Rust toolchain MSVC, Microsoft C++ Build Tools với workload **Desktop development with C++** và Microsoft Edge WebView2 Runtime. [Điều kiện chạy Tauri trên Windows](https://v2.tauri.app/start/prerequisites/#windows)

Giữ `node monitor.mjs` chạy ở cổng **5186**. Mở một PowerShell khác tại thư mục gốc của repo để chạy bản desktop.

```powershell
cargo run --locked --manifest-path src-tauri/Cargo.toml
```

Cửa sổ **CrewDeck** tải giao diện từ địa chỉ trong [cấu hình Tauri](src-tauri/tauri.conf.json). Bản thử có hộp thoại chọn thư mục của Windows. Cấu hình hiện tắt đóng gói bộ cài.

## Thiết lập văn phòng và theo dõi mục tiêu

1. **Đặt tên giám đốc.** Tên xuất hiện trên nhân vật và bảng tên ở tầng trên. Có thể chọn **Vào văn phòng ngay** và thêm mục tiêu sau.
2. **Thêm repo.** Chọn **Thêm mục tiêu → Repo trên máy**, trỏ đến thư mục Git đã clone hoặc khởi tạo bằng `git init`, rồi chọn **Kiểm tra & Thêm repo**. App dùng đường dẫn cục bộ, chẳng hạn `E:\DuAn\ung-dung`. Một URL GitHub cần được clone xuống máy trước.
3. **Thêm agent hoặc phiên.** Chọn **Agent** để theo dõi một nguồn log, hoặc **Phiên làm việc** để ghim đúng một phiên. Kiểm tra nguồn đọc được dữ liệu trước khi chọn phiên.
4. **Gắn repo.** Trong bảng **Agent** hoặc **Cài đặt → Mục tiêu**, chọn repo tương ứng để đối chiếu diễn biến của agent với thay đổi Git. Có thể kết nối log trước khi thêm repo.
5. **Chọn phạm vi xem.** Bộ chọn mục tiêu ở thanh trên chuyển giữa tổng quan, repo, agent và phiên. Bảng **Agent** hiện model, phiên, sự kiện cuối và thư mục hoặc tệp nguồn trong phần chi tiết.

### Thử bằng một repo riêng

Tạo repo thử từ thư mục gốc của CrewDeck. Sau khi thêm đường dẫn được in ra vào CrewDeck, chạy lệnh cuối để kiểm tra luồng cập nhật tệp.

```powershell
git init test-repos/sandbox-repo
Resolve-Path test-repos/sandbox-repo
```

```powershell
Add-Content test-repos/sandbox-repo/crewdeck-demo.txt 'Thay đổi thử trong CrewDeck'
```

Mở **Bảng LED và Diff**, chọn tệp vừa tạo và bấm **Xem diff** để xem phần nội dung mới. Đây là tệp thử trong thư mục `test-repos/` của bản clone.

### Di chuyển và tương tác

| Thao tác | Điều khiển |
| --- | --- |
| Đi bộ | `W` `A` `S` `D`, phím mũi tên hoặc bấm lên sàn |
| Xoay và thu phóng góc nhìn | Kéo chuột và cuộn bánh xe |
| Tương tác với người hoặc đồ vật ở gần | `E` hoặc bấm gợi ý trong cảnh |
| Đổi góc nhìn | `1` đến `5`, hoặc chọn Cửa vào, Khu agent, Phòng giám đốc, Bảng LED, Cầu Ba Son |
| Trò chuyện bằng điện thoại | `P` hoặc nút **Điện thoại** |
| Trò chuyện bằng máy tính của giám đốc | Đến cạnh bàn giám đốc, nhấn `M` hoặc bấm **Máy tính** |
| Mở Cài đặt | `Ctrl+,` |

Xem danh sách ngay trong **Cài đặt → Phím & điều khiển**. Hai điểm mở dùng cùng phiên chat. Mục **A16** theo dõi phần khung thiết bị gồm thân và viền điện thoại, viền và chân đế màn hình máy tính. [Checklist giao diện](CHECKLIST.md#a-vỏ-ứng-dụng-desktop-không-giống-web)

## Kết nối và theo dõi agent

Đọc log cục bộ không cần nhập API key trong CrewDeck. Khởi động agent để nó tạo log, sau đó vào bảng **Agent**, chọn **Kiểm tra kết nối** và mở phần chi tiết phiên để xem CrewDeck đang đọc dữ liệu ở đâu. Ký hiệu `~` là thư mục người dùng Windows.

| Nền tảng | Nguồn theo dõi mặc định | Dữ liệu đọc được khi nguồn có ghi |
| --- | --- | --- |
| Codex | `~/.codex/sessions/`, các tệp `rollout-*.jsonl` | Phiên, model, thư mục làm việc, trạng thái lượt chạy, lệnh và thao tác tệp |
| Antigravity | `~/.gemini/antigravity/brain/`, `~/.gemini/antigravity-cli/brain/` hoặc `~/.gemini/antigravity-ide/brain/`. Mỗi phiên có `.system_generated/logs/transcript.jsonl` | Phiên, model, trạng thái, thao tác tệp, lệnh, trình duyệt và artifact |
| Claude Code | `~/.claude/sessions/*.json` và các tệp `.jsonl` trong `~/.claude/projects/` | Phiên, model, thư mục làm việc, trạng thái và sự kiện công cụ. Thông tin sẽ ít hơn nếu chỉ có tệp trạng thái phiên |
| Hermes Agent | Chưa có bộ đọc log trong bản này | Có kênh trò chuyện qua gateway cục bộ |

Bạn có thể chỉ định thư mục log khác khi thêm agent hoặc phiên. Ghim mục tiêu **Phiên làm việc** nếu muốn tiếp tục theo dõi cùng mã phiên khi agent mở các phiên mới. **Hoạt động gần nhất** cho biết nguồn chỉ xác nhận được mốc hoạt động. **Chưa có tín hiệu** hoặc lỗi ở bảng Agent cho biết app chưa nhận được dữ liệu từ nguồn. Khi backend ngắt kết nối, giao diện hiện trạng thái mất kết nối và thử lại.

### Đọc nhật ký và mở diff

- **Hệ thống tệp · chưa xác định tác nhân** xuất hiện khi bộ theo dõi thấy sự kiện tệp trong repo. Việc lưu tệp có thể hiện trước kết quả quét Git.
- **Git phát hiện · chưa xác định agent** xuất hiện khi Git thấy thay đổi mà CrewDeck chưa đối chiếu được với báo cáo sửa tệp của một agent.
- **Agent báo** xuất hiện với sự kiện lấy từ log agent. Bảng **Nhật ký** tách thao tác đọc, sửa tệp và chạy lệnh. App chỉ gắn tên agent vào thay đổi Git khi báo cáo sửa tệp phù hợp với thay đổi đó.

Vào **Nhật ký** để lọc theo loại sự kiện hoặc nguồn. Bấm **Xem diff** ở một thay đổi có dữ liệu Git, hoặc mở tệp từ **Bảng LED và Diff**. Trình xem hiện repo, nhánh, nguồn và phần dòng thêm hoặc xóa. Sự kiện chỉ đọc tệp không có diff. Bản xem trước báo riêng cho tệp nhị phân, nội dung vượt giới hạn và đường dẫn bị chặn như `.env` hoặc tệp khóa riêng.

Bản dev lắng nghe sự kiện từ các repo và thư mục log đã kết nối. Server báo về giao diện khi có sự kiện và CrewDeck vẫn quét định kỳ để lấy lại trạng thái nếu mất luồng cập nhật.

## Gửi chỉ dẫn cho agent

1. Thêm repo cần làm việc. Nếu mở chat từ thẻ một agent đã kết nối, gắn repo với thẻ đó.
2. Mở **Agent → Trò chuyện**, hoặc dùng `P` và `M` trong văn phòng. Chọn **Nguồn agent**, **Repo** và **Phiên**, rồi bấm **Mở trò chuyện**.
3. **Phiên trong CrewDeck** mở cuộc trò chuyện riêng cho lần điều phối này. **Phiên Codex đang theo dõi** dùng đúng phiên Codex hiện có nếu App Server xác nhận kênh điều khiển. Nếu xác nhận thất bại, CrewDeck báo lỗi và giữ lựa chọn phiên.
4. Kiểm tra repo và phiên trước khi gửi. Chỉ dẫn được chuyển tới agent thật. Agent có thể thao tác trong repo theo quyền của CLI hoặc gateway. Các nút chen chỉ dẫn và dừng chỉ xuất hiện khi kênh đang hỗ trợ thao tác đó.

| Kênh chat | Cần chuẩn bị | Trạng thái |
| --- | --- | --- |
| Codex | CLI `codex` đã cài và đăng nhập. Dùng App Server | Đã gửi và nhận phản hồi thật trong phiên CrewDeck. Kênh gắn vào phiên bên ngoài cần App Server proxy xác nhận đúng phiên. Đã kiểm tra chen chỉ dẫn và dừng bằng dữ liệu test |
| Claude Code | CLI `claude` đã cài và đăng nhập | Đã kiểm tra gửi và tiếp tục phiên CrewDeck bằng dữ liệu test. Còn kiểm thử với CLI thật |
| Antigravity | CLI `agy` đã cài và đăng nhập | Đã kiểm tra gửi và tiếp tục phiên CrewDeck bằng dữ liệu test. Còn kiểm thử với CLI thật |
| Hermes Agent | Gateway lắng nghe trên localhost và token của gateway | Đã kiểm tra giao thức HTTP và mã phiên bằng dữ liệu test. Còn kiểm thử với gateway thật |

Khi cấu hình Hermes, đặt biến môi trường cho tiến trình chạy `node monitor.mjs`. Token là của gateway tại máy bạn. Lịch sử theo dõi được lưu vào profile. Server dev giữ phiên trò chuyện trong bộ nhớ trong lúc chạy.

## Cấu hình và dữ liệu

| Biến môi trường | Mặc định | Công dụng |
| --- | --- | --- |
| `ANTI_MONITOR_PORT` | `5186` | Cổng server Node.js cục bộ. Bản thử Tauri trỏ đến `5186` theo cấu hình |
| `CREWDECK_DATA_DIR` | `.crewdeck-data/` trong repo CrewDeck | Lưu mục tiêu, cài đặt và lịch sử theo dõi |
| `CREWDECK_HERMES_PORT` | `8642` | Cổng Hermes Gateway trên `127.0.0.1` |
| `CREWDECK_HERMES_TOKEN` | Chưa đặt | Token kết nối Hermes Gateway |
| `CREWDECK_VERIFY_URL` | `http://localhost:5186/` | URL phát triển cho `scripts/verify-characters.mjs` |
| `CREWDECK_CDP_URL` | `http://127.0.0.1:9226` | Địa chỉ Chrome DevTools Protocol cho `scripts/verify-characters.mjs` |

Dữ liệu nằm trong `crewdeck.sqlite` khi Node hỗ trợ SQLite. Bản dự phòng ghi `crewdeck-store.json`. Dùng profile khác để thử thiết lập lần đầu mà vẫn giữ nguyên profile đang dùng.

```powershell
$env:CREWDECK_DATA_DIR = Join-Path (Get-Location) 'test-install/clean-profile'
node monitor.mjs
```

Backend dev chỉ lắng nghe trên `127.0.0.1`. Theo dõi Git và log dùng dữ liệu trên máy. Chế độ trò chuyện chuyển chỉ dẫn theo cơ chế của nhà cung cấp đã chọn và dùng quyền của agent đó. Profile, SQLite, repo thử và ảnh kiểm chứng nằm trong các thư mục đã bỏ qua bằng [`.gitignore`](.gitignore).

## Kiểm thử và phát triển

Chạy từ thư mục gốc repo. Các lệnh dưới đây chuẩn bị thư mục đầu ra và một repo riêng cho bộ test, sau đó kiểm tra trạng thái backend, connector, diff và chat. Hai script kiểm tra chat và theo dõi tạo dữ liệu thử, không cần gửi prompt thật.

```powershell
New-Item -ItemType Directory -Force -Path 'renders','test-install' | Out-Null
git init test-repos/sandbox-repo
$env:CREWDECK_DATA_DIR = Join-Path (Get-Location) 'test-install/clean-profile'
node monitor.mjs --once
node scripts/verify-monitoring.mjs
node scripts/verify-agent-chat.mjs
```

`monitor.mjs --once` in một bản trạng thái JSON rồi tự thoát. Trường `storageEngine` cho biết chế độ lưu. Hai script tiếp theo tạo `renders/verify-monitoring.json` và `renders/verify-agent-chat.json`.

Để kiểm tra giao diện, giữ server dev đang chạy và mở một phiên Edge riêng có bật cổng CDP. Chạy các lệnh từ thư mục gốc của dự án. Lệnh mở Edge dùng đường dẫn cài mặc định trên Windows.

```powershell
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$edgeProfile = Join-Path (Get-Location) 'test-install/verify-edge'
& $edge "--user-data-dir=$edgeProfile" '--remote-debugging-port=9226' 'http://localhost:5186/'
```

Sau khi tab CrewDeck đã mở, chạy từng kiểm thử dưới đây và chờ lệnh trước kết thúc. Trước khi chạy `chat-devices`, hoàn tất thiết lập lần đầu, thêm ít nhất một repo thử đang hoạt động và cài CLI `codex` để CrewDeck nhận diện kênh trò chuyện. Bài kiểm thử mở và dùng lại phiên mà không gửi prompt.

```powershell
node scripts/verify-characters.mjs realtime
node scripts/verify-characters.mjs activity-diff
node scripts/verify-characters.mjs chat-devices
```

Mở các ảnh trong `renders/` để kiểm tra cảnh, đường đi tới bàn giám đốc và giao diện hai thiết bị. Script `scripts/perf-bench.mjs` cũng dùng cổng CDP `9226`. Chạy `node scripts/perf-bench.mjs docs/perf-after.json` để lưu báo cáo khung hình cho lần đo đang chạy.

### Đọc mã và theo dõi tiến độ

| Thành phần | Vị trí |
| --- | --- |
| Giao diện, mục tiêu, nhật ký, diff và chat | [`app.js`](app.js), [`index.html`](index.html), [`style.css`](style.css) |
| Cảnh 3D, camera, nhân vật và ngoại cảnh | [`office.js`](office.js), [`office-layout.js`](office-layout.js), [`office-characters.js`](office-characters.js), [`saigon.js`](saigon.js) |
| Dev server, theo dõi tệp, Git, connector và dữ liệu | [`monitor.mjs`](monitor.mjs), [`server/`](server/) |
| Gửi tin nhắn tới các nền tảng agent | [`server/agent-chat.mjs`](server/agent-chat.mjs) |
| Cửa sổ Windows, WebView2 và hộp thoại chọn thư mục | [`src-tauri/`](src-tauri/) |

Mục tiêu hiệu năng là máy 4 nhân, RAM 8 GB, GPU tích hợp. Tổng RAM cây tiến trình CrewDeck tối đa **1.000 MB**, tính cả WebView2 và backend chạy cùng app. Đây là tiêu chí nghiệm thu còn phải đo. Repo có [số đo trước tối ưu](docs/perf-before.json). Tiến độ đo, cấu hình đồ họa và đóng gói nằm trong [`CHECKLIST.md`](CHECKLIST.md). Khi đóng góp, đọc [`AGENTS.md`](AGENTS.md) để biết giới hạn repo thử, yêu cầu xem ảnh sau thay đổi UI và quy tắc commit.

## Xử lý lỗi thường gặp

| Triệu chứng | Cách kiểm tra |
| --- | --- |
| Không mở được văn phòng | Kiểm tra `node monitor.mjs` còn chạy và dùng cổng terminal in ra. Với Tauri, xác nhận dev server ở `5186` |
| `EADDRINUSE` | Cổng đang có tiến trình sử dụng. Dùng server CrewDeck đang chạy hoặc đặt `$env:ANTI_MONITOR_PORT = '5187'` trước khi khởi động một bản dev riêng và mở đúng URL |
| Thư mục Git không hợp lệ | Chọn bản clone cục bộ, chạy `git -C 'E:\DuAn\ung-dung' rev-parse --show-toplevel` để kiểm tra, rồi dùng đường dẫn Git trả về |
| Agent chưa có tín hiệu | Tạo một phiên trong công cụ gốc, kiểm tra thư mục log, sau đó bấm **Kiểm tra kết nối**. Nếu mục tiêu ghim một phiên, kiểm tra đúng mã phiên đó |
| Chat báo HTTP 404 | Kiểm tra `/api/chat/providers` trên chính địa chỉ đang mở. Nếu endpoint báo 404, khởi động lại dev server bằng mã mới và tải lại CrewDeck. Nếu chỉ một cuộc trò chuyện cũ báo 404 sau khi khởi động lại, mở lại chat từ bảng **Agent** |
| Không tìm thấy kênh chat | Kiểm tra CLI có trên `PATH` của tiến trình Node, trạng thái đăng nhập hoặc biến môi trường Hermes. Khởi động lại dev server sau khi đổi môi trường |
