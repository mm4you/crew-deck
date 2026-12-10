# AGENTS.md — Hướng dẫn cho agent làm tiếp CrewDeck

> Đọc file này trước, rồi đọc `CHECKLIST.md`. Hai file này là nguồn sự thật để làm tiếp.
> Phần "Đã xác nhận" ghi những gì đã thấy tận mắt trong tệp/log. Phần "Chưa xác nhận" thì phải tự kiểm lại trước khi tin.

## 1. Sản phẩm
**CrewDeck** là ứng dụng **desktop Windows**. Kiến trúc đã chốt là **Tauri + Rust**, giữ giao diện và cảnh Three.js trong WebView2. Người dùng xem AI agent (Codex, Antigravity, Claude Code) làm việc trong văn phòng 3D bối cảnh Saigon Marina IFC. App theo dõi hoạt động agent, thay đổi Git trên máy và cho xem diff.
- Chuyển nền desktop theo từng phần. Bản thử Tauri dùng dev server `node monitor.mjs` để đối chiếu hành vi. Chuyển Git, connector log, SQLite và hộp thoại thư mục sang Rust trước khi nghiệm thu bản phân phối.
- Giai đoạn đầu: tương tác trong văn phòng, theo dõi agent, xem diff. Giao việc thật cho agent, đồng bộ, workspace chung là giai đoạn sau.
- Sau khi ổn: tối ưu CPU/RAM/GPU, đưa lên Microsoft Store, có bản macOS.

## 2. Ràng buộc cứng
- `D:\khang-qlcsvc` **chỉ đọc**. Không sửa, không ghi, không chạy lệnh Git làm thay đổi repo đó.
- Dự án, asset, bản render, bộ cài, môi trường test đặt trên ổ `E:`. Repo test ghi được: `E:\antigravity-monitor\test-repos\sandbox-repo`.
- Repo mã nguồn local ở `E:\antigravity-monitor` dùng nhánh `main`, với `origin` là `https://github.com/mm4you/crew-deck.git`. `.gitignore` loại dữ liệu app, profile thử, ảnh kiểm chứng và thư mục build. Phân biệt repo mã nguồn với repo riêng của Văn phòng mẫu (`test-install/van-phong-mau/sandbox`).
- Dev server: `http://localhost:5186` (`node monitor.mjs`).
- Không dùng API key trừ khi tích hợp thật sự cần. Ưu tiên nguồn log/cơ chế chính thức, đọc cục bộ.
- Không bịa dữ liệu: nhân vật chỉ "rảnh/làm việc" khi nguồn xác nhận. Chỉ có thời điểm cuối → "Hoạt động gần nhất". Không có gì → "Chưa có tín hiệu". Chỉ gắn tên agent vào thay đổi khi có dữ liệu xác nhận; còn lại ghi "Git phát hiện · chưa xác định agent".
- Giữ nguyên thẻ `<script type="importmap">` trong `index.html` (CSP của `server/app-server.mjs` băm SHA-256 của nó).

## 2b. Mục tiêu hiệu năng: chạy nhẹ trên máy yếu
Người dùng muốn app **càng nhẹ càng tốt**, không được giả định máy mạnh. Máy dev (Core 5 210H, 20 GB, RTX 3050) chỉ để đo, không phải cấu hình mục tiêu. Hãy nhắm máy 4 nhân, 8 GB RAM, chỉ GPU tích hợp (người dùng đã đồng ý đề xuất này). **RAM toàn bộ cây tiến trình CrewDeck tối đa 1 GB (1.000 MB)**, kể cả WebView2 và backend chuyển tiếp nếu dùng khi đo. Cài đặt phải có tuỳ chỉnh đồ họa Tự động / Thấp / Trung bình / Cao (mục G7 trong `CHECKLIST.md`). Đo thêm với CPU throttle 4×/6× và GPU tích hợp. Chi tiết ở mục G của `CHECKLIST.md` (G0–G0g): tự nhận diện cấu hình, chế độ Lite, ngân sách RAM/CPU, nén asset, giảm tiến trình WebView2 và giảm tải nền.

## 3. Quy tắc làm việc (rút từ phản hồi của người dùng)
1. **Phải nhìn ảnh.** Sau mỗi thay đổi 3D/UI: chụp, mở ảnh bằng `read_file`, đánh giá trung thực. Chạy script/CDP không thay được việc nhìn. Người dùng đã phàn nàn vì điều này.
2. Nhắc lại của người dùng: đây là **app desktop**, giao diện không được có cảm giác web.
3. Chỉ tick `[x]` trong `CHECKLIST.md` sau khi đã test và có bằng chứng (đường dẫn ảnh/log).
4. Dùng các skill thiết kế đã cài: `impeccable` (đọc `reference/craft-floor.md` trước khi sửa UI), `design-taste-frontend`, `high-end-visual-design`, `redesign-existing-projects`. Chế độ của UI này là "Operate" (công cụ, ưu tiên dễ quét và nhất quán).
5. Khi tối ưu, đo trước-sau trên cùng máy, ghi rõ cấu hình máy và chỗ còn giật.
6. Báo cáo trung thực: nêu mục nào chưa đạt/chưa làm. Không nói "tất cả đạt" nếu có mục lỗi hay bỏ qua.
7. Khi đã kiểm xong từng phần, tạo một commit Git local cho phần đó.

## 4. Sơ đồ mã nguồn
Số dòng đo ở cuối phiên trước.

| Tệp | Dòng | Vai trò |
|---|---|---|
| `monitor.mjs` | – | Điểm vào server dev, cổng 5186 |
| `src-tauri/` | – | Cửa sổ Tauri + Rust, hiện dùng server dev để kiểm tương thích |
| `server/app-server.mjs` | – | REST API, phục vụ tĩnh (gồm `three`, addons ánh sáng, `Xbot.glb`), kiểm tra Host/Origin, CSP |
| `server/store.mjs` | – | Lưu trữ SQLite (`node:sqlite` `DatabaseSync`, WAL, cắt bớt 10.000 dòng `activity_history`), dự phòng JSON. Thư mục dữ liệu: biến `CREWDECK_DATA_DIR` (mặc định `.crewdeck-data/`) |
| `server/git-service.mjs` | – | Git đa repo: status, commit, diff, xem trước tệp untracked, chặn `.env`/khoá/bí mật |
| `server/connectors/{common,codex,antigravity,claude-code,index}.mjs` | – | Đọc log cục bộ của từng agent + kiểm tra kết nối |
| `app.js` | 1094 | Logic UI: mục tiêu, onboarding, dock, diff, cài đặt |
| `index.html` / `style.css` | 353 / 464 | Khung app, dialog, kiểu dáng |
| `office.js` | 625 | Render Three.js, camera, vòng lặp, tiết kiệm điện, `window.__crewdeckPerf()` |
| `office-layout.js` | 1400 | Bố cục văn phòng, nội thất, ánh sáng, cầu thang, phòng giám đốc |
| `office-characters.js` | 931 | Nhân vật Mixamo `Xbot.glb`, hoạt ảnh, tư thế ngồi, đi bộ, click-to-walk |
| `saigon.js` | 671 | Ngoại cảnh: trời, sông, cầu Ba Son, toà nhà, Thủ Thiêm |
| `scripts/perf-bench.mjs` | – | Đo hiệu năng 5 kịch bản qua CDP |
| `scripts/verify-all.mjs`, `scripts/verify-visual.mjs` | – | Script kiểm thử/chụp ảnh (chụp vào `renders/`) |
| `docs/perf-before.json` | – | Số đo trước tối ưu |

Gốc thư mục còn các ảnh/tệp phụ cũ (`office-*.png`, `diagnostic.png`, `.verify-office.mjs`, `.chromium-verify/`); có thể dọn nhưng hỏi lại trước khi xoá.
Asset trong `assets/`: `Xbot.glb`, `director-avatar.glb`, `codex-avatar.glb`, `antigravity-avatar.glb`, `agent-office.glb`, `executive-office.glb`, `ficus.glb`, ảnh sàn/gỗ, font Manrope, logo/icon. (Chưa kiểm tra tệp nào đang thực sự được nạp.)
`package.json` dùng `three` 0.183.2. Dependency của desktop nằm trong `src-tauri/Cargo.toml`.

## 5. Đã xác nhận (từ phiên trước)
- Đo trước tối ưu (Intel Graphics, 1440x900): đi bộ 68.4 FPS, 1% low 28.8 FPS, khung hình tệ nhất 48.5 ms; xoay camera 91.2 FPS; chuyển tầng có khựng tối đa 270.8 ms; nhiều agent 143.5 FPS.
- Backend SQLite, Git đa repo, 3 connector đã chạy thử với log thật trên máy (Codex `gpt-6.2-sol`, Antigravity `gemini-4-hydrogen-high`, Claude Code `claude-sonnet-5-5`).
- `GLTFLoader` bỏ dấu `:` khỏi tên xương Mixamo (`mixamorig:Hips` → `mixamorigHips`); code chuẩn hoá bằng `.replace(/^mixamorig:?/i, '')`.
- Máy dev: Intel Core 5 210H (8 nhân), RAM 20 GB, Intel Graphics + NVIDIA RTX 3050 Laptop, Windows 11, Node v22.14.0.
- Xem ảnh `renders/verify-*.png` (xem trong phiên này) thấy **chưa đạt**: giám đốc là robot đen-vàng bóng; agent là hình người xanh ngọc trơn; nhãn agent chồng nhau, tên model bị cắt; vỏ app còn nút góc nhìn ở titlebar và tab trùng trong dock; toà nhà ngoại cảnh là khối xám, cây hình cầu, nước phẳng, trời trắng, trần trắng; phòng giám đốc sơ sài; màn thiết lập lần đầu lỏng.

## 6. Chưa xác nhận / cần kiểm lại
- Các sửa cuối phiên trước ở `office-characters.js` (áo quần mềm gắn xương, strafe A/D, click-to-walk) và `office.js` (power saver, ẩn nhãn tầng dưới ở view giám đốc) **chưa được chụp lại để xem**.
- Chưa có số đo "sau" (`docs/perf-after.json`) và `docs/PERFORMANCE.md`.
- Chưa nghiệm thu Tauri, backend Rust, bộ cài, Store, macOS và CI.
- `.crewdeck-data/` đang chứa dữ liệu thử (tên giám đốc "Khang", 5 mục tiêu). Muốn thử onboarding sạch thì đặt `CREWDECK_DATA_DIR` sang thư mục khác trên `E:`, không xoá bừa.
- Chưa rõ daemon `monitor.mjs` còn chạy không: kiểm bằng `manage_task list` hoặc truy cập `localhost:5186` trước khi khởi động lại.

## 7. Ghi chú kỹ thuật cho việc sửa nhân vật
Xương Mixamo trong `Xbot.glb`: `Armature` scale 0.01, `mixamorig:Hips` nghỉ ở y≈104. Clip có sẵn: `agree, headShake, idle, run, sad_pose, sneak_pose, walk`.
Phân tích từ ảnh lỗi người dùng gửi (agent chơi game dang tay, hông thấp): trục xương cánh tay Mixamo chạy dọc ±X nên xoay `rotation.x` của `ForeArm` chỉ xoắn cổ tay chứ không gập khuỷu. Hướng sửa đề xuất (cần thử và nhìn ảnh để xác nhận, chưa kiểm chứng):
- Vung tay ra trước: `LeftArm.rotation.y` âm, `RightArm.rotation.y` dương; hạ vai bằng `rotation.z`.
- Gập khuỷu: `ForeArm.rotation.y` (trái âm, phải dương).
- Hông ngồi: giảm `hipsDrop` (đang 38 khi chơi game) xuống khoảng 32–34 rồi chỉnh theo mặt ghế.
Tư thế ngồi nằm ở `office-characters.js` quanh dòng 285–415 (`sit_work`, `sit_game`, …). Ghế game ở `office-layout.js` (`gameChair`, `gameSeat`).

## 8. Cách chạy & kiểm thử
```powershell
cd E:\antigravity-monitor
node monitor.mjs                       # server dev, http://localhost:5186
node scripts/perf-bench.mjs            # đo hiệu năng (xem tham số trong tệp)
node scripts/verify-visual.mjs         # chụp ảnh vào renders/
$env:CREWDECK_DATA_DIR="E:\antigravity-monitor\test-install\clean-profile"   # profile sạch để thử onboarding
```
Sau khi chụp ảnh, mở từng ảnh trong `renders/` bằng `read_file` để xem.

## 9. Thứ tự làm đề xuất
1. Nhân vật (B trong checklist): bỏ vỏ robot, vật liệu da/áo/tóc, sửa tư thế; chụp cận cảnh từng hoạt động.
2. Vỏ app (A): một điều hướng duy nhất, thanh camera dưới khung 3D, giảm chồng nhãn, thiết kế lại onboarding/dock.
3. Nội thất & phòng giám đốc (C).
4. Ngoại cảnh (D), đối chiếu tài liệu tham khảo người dùng đưa (ankapong 3D map, Sketchfab saigon3dcity). Kiểm tra giấy phép trước khi dùng asset ngoài.
5. Đo hiệu năng sau (G), Tauri + Rust + bộ cài + Store + macOS (H), nghiệm thu (F), rồi tick checklist.

## 10. Bàn giao cho Antigravity
- Đã hoàn tất và tick `[x]` trong `CHECKLIST.md`: **A1, A2, A3, A4, A5, A7, A8, A16, B1**.
- Môi trường desktop Windows đã cài sẵn trên ổ `E:`: **Rust `1.100.1`** (`E:\rust`) + **Visual Studio Build Tools 2022** (`E:\vs-buildtools`, `E:\Windows Kits\10`); `src-tauri/target/debug/crewdeck.exe` biên dịch và chạy thật qua thanh tiêu đề 36 px (`A2`).
- Nhắc người dùng đồng ý hoãn tối ưu RAM WebView2 (`< 1.000 MB`, hiện ~1.5 GB trước tối ưu) xuống mục **G** để làm tuần tự từ trên xuống.
- Phần **A15** đã tích hợp đủ 5 nguồn (**Codex**, **Claude Code**, **Antigravity**, **OpenCode**, **Hermes Agent**) × 2 kênh (`App Server / Gateway HTTP` và `CLI`) × 2 chế độ phiên (`Phiên mới` và `Tiếp tục phiên đang theo dõi`) kèm connector SQLite chỉ đọc cho OpenCode (`server/connectors/opencode.mjs`). Codex đã có phản hồi thật; 4 kênh còn lại đã kiểm hợp đồng bằng fixture (`node scripts/verify-agent-chat.mjs`) và còn chờ test lượt chat thật end-to-end.
- Bước kế tiếp theo đúng thứ tự trên xuống dưới trong `CHECKLIST.md`: **A6 (Cài đặt)**, sau đó **A9 → A15**, **B2+**, **C** (nhớ C14 hai màn hình mỗi bàn và C18 TV phát video tắt tiếng / dán link YouTube), **D**, **G**, **H**, **F**.
- Sau mỗi phần kiểm xong: chụp ảnh, mở xem bằng `read_file`, tick `CHECKLIST.md` và commit Git local. Luôn dùng author Git là chủ repo `mm4you <199546371+mm4you@users.noreply.github.com>` (đã lưu sẵn trong `.git/config`, không commit bằng `Antigravity <antigravity@localhost>`). Không `git push` khi chưa hỏi xác nhận của người dùng.
