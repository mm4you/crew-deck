# CrewDeck — Checklist hoàn thiện & nghiệm thu

**CrewDeck là ứng dụng desktop Tauri + Rust, giữ cảnh Three.js trong WebView2.** Đọc kèm [AGENTS.md](AGENTS.md) (ngữ cảnh, ràng buộc, sơ đồ mã).
Dev: `http://localhost:5186` (`node monitor.mjs`). Mọi thứ trên ổ `E:`. `D:\khang-qlcsvc` chỉ ĐỌC.

## Quy tắc
1. Chỉ tick `[x]` khi đã chạy kiểm tra **và đã mở ảnh để nhìn**. Điền **Kết quả** + **Bằng chứng** (đường dẫn ảnh/log) ngay dưới mục.
2. Sau mỗi sửa 3D/UI: chụp lại → `read_file` ảnh → đánh giá trung thực → mới tick.
3. Chưa đạt thì giữ `[ ]` và ghi lý do. Không tick "cho xong".
4. Mỗi mục có **Cách kiểm** để phiên sau làm lại được.

**Ảnh chuẩn cần có trong `renders/`** (đặt tên cố định để so trước/sau): `final-entrance.png`, `final-agents-floor.png`, `final-meeting.png`, `final-pantry.png`, `final-lounge.png`, `final-director.png`, `final-director-down.png`, `final-balcony-river.png`, `final-night.png`, `final-pose-work.png`, `final-pose-game.png`, `final-pose-nap.png`, `final-pose-movie.png`, `final-pose-coffee.png`, `final-walk.png`, `final-onboarding.png`, `final-dock-overview.png`, `final-dock-agents.png`, `final-dock-led.png`, `final-dock-log.png`, `final-diff.png`, `final-settings.png`, `final-state-loading.png`, `final-state-empty.png`, `final-state-error.png`, `final-state-offline.png`.

## Hiện trạng (đã xem ảnh `renders/verify-*.png`, chưa đạt)
Giám đốc là robot đen-vàng bóng · agent là người xanh ngọc trơn · tay/hông ngồi sai (ảnh người dùng gửi) · nhãn agent chồng nhau và cắt tên model · titlebar còn nút góc nhìn, dock còn tab trùng · ngoại cảnh toà nhà khối xám, cây cầu tròn, nước phẳng, trời trắng, trần trắng · phòng giám đốc sơ sài · onboarding lỏng.

## Tiêu chuẩn độ chi tiết (người dùng yêu cầu CAO — áp dụng cho mọi mục 3D)
- **Mỗi món đồ gồm nhiều bộ phận thật**, không phải 1 khối hộp. Ví dụ ghế: đệm ngồi + lưng lưới + tay vịn + cần nâng + 5 chân + bánh xe; màn hình: viền + mặt + chân đế + cổ + logo + cổng; cốc: thân + quai + vành + cà phê bên trong.
- **Đọc được bằng mắt ở 3 khoảng cách:** xa (nhận ra khu), vừa (nhận ra món), gần (thấy bản lề, núm, đường may, vân, chữ). Chụp cận từng khu để chứng minh.
- **Vật liệu có thông số riêng** (màu, độ nhám, kim loại, normal/vân), không dùng một màu phẳng cho nhiều thứ. Vết mòn/bo cạnh nhẹ (bevel) cho đồ nội thất, không cạnh vuông cắt cứng.
- **Có chữ/biển/logo thật** ở nơi đáng có (bảng tên, menu, bảng trắng, nhãn phòng, màn hình, poster), đọc được khi lại gần.
- **Mật độ đồ đạc hợp lý:** mỗi khu ≥ số món tối thiểu ghi ở mục C (ví dụ mỗi bàn ≥ 8 món nhỏ, pantry ≥ 15 món, phòng họp ≥ 12 món, phòng giám đốc ≥ 25 món, góc game ≥ 12 món), nhưng không rối, vẫn chừa lối đi.
- **Ánh sáng/bóng chi tiết:** vệt nắng, bóng tiếp xúc, phản chiếu kính, đèn phát sáng thật (emissive) cho màn hình/LED/đèn bàn.
- **Có chuyển động nhỏ:** màn hình nhấp nháy nội dung, hơi nước ly cà phê, lá cây khẽ rung, rèm đung đưa nhẹ, đèn trạng thái.
- **Tự kiểm bằng ảnh cận** (crop 100%) cho từng khu trước khi tick; ghi vào "Kết quả" những chi tiết còn thiếu.
- **Cân bằng hiệu năng:** chi tiết cao ở mức Cao/Trung bình, giản lược có chủ ý ở mức Thấp (xem G7), dùng instancing/gộp mesh/LOD để vẫn nhẹ.

---

## A. Vỏ ứng dụng Desktop (không giống web)
- [x] **A1. Một điều hướng duy nhất.** Rail trái là nơi duy nhất đổi panel. Xoá `.panel-nav` trong `#inspector`. Chuyển `#views` (Cửa vào / Khu agent / Phòng giám đốc / Bảng LED / Cầu Ba Son) từ titlebar xuống thanh camera gọn đáy khung 3D.
  - Đạt: không còn 2 nơi cùng đổi panel; thanh camera không che gợi ý `E`, nhãn khu vực hay move-pad. Giữ nguyên các id `#views`, `[data-view]`, `[data-rail]`, `#inspector`.
  - Cách kiểm: chụp `final-dock-overview.png`; Tab qua toàn bộ điều khiển, không có mục trùng.
  - Kết quả: lúc mở app, bảng phải thu gọn. Năm nút bên trái mở đúng panel, Tab đi qua năm góc nhìn theo thứ tự. Góc nhìn và điều khiển ngày đêm nằm dưới canvas ở 1280×720 và 1920×1080. Đã xem lại ảnh ở cả hai cỡ cửa sổ. Kiểm nhãn trong các góc nhìn còn lại ở A12.
  - Bằng chứng: `renders/final-desktop-workspace.png`, `renders/final-dock-overview.png`, `renders/final-dock-overview-wide.png`, `renders/verify-desktop-navigation.json`.
- [x] **A2. Titlebar kiểu app.** Vùng kéo, nút thu nhỏ/phóng to/đóng (Tauri), tên app + bộ chọn mục tiêu + nút thêm; bỏ "pill" kiểu web. Cao ~36px.
  - Kết quả: Đã sửa CSP (`connect-src` thêm `ipc: http://ipc.localhost` trong `server/app-server.mjs`), bật `"local": true` và đủ quyền cửa sổ trong `src-tauri/capabilities/titlebar.json`, biên dịch thành công `src-tauri/target/debug/crewdeck.exe` trên Rust `1.100.1` + VS Build Tools 2022 (`E:\vs-buildtools`). Kiểm thử trực tiếp trên cửa sổ Tauri thật (`crewdeck.exe`, DPI 125%): thanh 36 px không viền OS kép, không có `.pill`, vùng kéo `data-tauri-drag-region` rộng 538 px, bấm `#win-max` phóng to thật (`osIsZoomed: true`, nút tự đổi sang biểu tượng Khôi phục `maxRestoreShown: true`), bấm lại khôi phục (`osRestored: true`), bấm `#win-min` thu nhỏ (`osMin: true`) và bấm `#win-close` thoát tiến trình sạch (`closedCleanly: true`, 0 lỗi console/IPC). Đã mở ảnh thật (`final-tauri-a2.png`, `final-tauri-a2-maximized.png`) để kiểm tra.
  - Bằng chứng: `renders/final-tauri-a2.png`, `renders/final-tauri-a2-maximized.png`, `renders/verify-tauri-a2.json`, `renders/final-titlebar-desktop.png`, `renders/final-titlebar-maximized.png`, `renders/verify-titlebar.json`.
- [x] **A3. Dock phải.** Thang chữ (tiêu đề/nhãn/số liệu), khoảng cách, màu trạng thái dùng chung toàn app. Không khoảng trống chết. Tổng quan có dải KPI: số mục tiêu · agent đang làm · thay đổi chưa commit.
  - Đạt: ở 1280×720 và 1920×1080 đều không cắt chữ, không thanh cuộn ngang.
  - Kết quả: dock rộng 358 px ở 1280×720 và 405 px ở 1920×1080. Tiêu đề và trạng thái đứng yên khi cuộn. Năm bảng không có cuộn ngang ở hai cỡ cửa sổ. Đã xem ảnh tổng quan, Agent, LED và nhật ký. Bảng Agent dùng các hàng có đường phân cách. Tiêu đề phiên dài có phần xem đầy đủ, còn model và đường dẫn tự xuống dòng.
  - Bằng chứng: `renders/final-dock-*.png`, `renders/final-agent-source-verified.png`, `renders/verify-desktop-navigation.json`.
- [x] **A4. Trạng thái và phím.** Hiện kết nối, giờ cập nhật và mục tiêu trong đầu bảng theo dõi. Hướng dẫn thao tác nằm trong Cài đặt → Phím & điều khiển. Bỏ thanh trạng thái ở đáy cửa sổ theo góp ý của người dùng.
  - Kết quả: đã xem trạng thái cập nhật và mất kết nối, kiểm đầu bảng không cuộn theo nội dung và mở trang phím riêng trong Cài đặt.
  - Bằng chứng: `renders/final-dock-overview.png`, `renders/final-state-offline.png`, `renders/final-settings.png`, `renders/verify-app-states.json`.
- [x] **A5. Thiết lập lần đầu.** Bước 1 đặt tên giám đốc (xem trước bảng tên, không chip lạc chỗ). Bước 2 "Thêm mục tiêu theo dõi" với 3 thẻ: Repo trên máy / Agent (Codex, Antigravity, Claude Code) / Phiên làm việc. Cho kết nối agent trước khi có repo. Có nút chọn thư mục bằng hộp thoại hệ điều hành.
  - Đạt: hoàn tất được với chỉ tên + 1 agent, không repo. Ảnh `final-onboarding.png`.
  - Kết quả: Hộp thoại desktop ghim đầu `.modal-head` và chân `.onboarding-foot`, bỏ hoàn toàn `.modal-kicker`; vùng xem trước 2 cột (`Thẻ nhân vật` / `Bảng tên phòng`) gắn gọn ngay dưới ô nhập tên giám đốc (`previewBelowInput: true`). Thử nghiệm trên profile sạch hoàn tất với tên `Minh` + 1 agent Codex và 0 repo (`repoCount: 0, agentCount: 1`), hộp thoại chọn thư mục hệ điều hành điền đúng đường dẫn qua `pickFolderHandler` (và `pickFolderWindows()` khi chạy thực tế trên Windows), nút tab Agent và chân hộp thoại đều hiển thị trọn vẹn (`footVisible: true, agentAddVisible: true`), tải lại trang giữ nguyên tên và không mở lại onboarding. Đã mở xem cả hai ảnh `final-onboarding.png` và `final-onboarding-agent.png`.
  - Kết quả bổ sung: kiểm nhận repo đã `git init` trước commit đầu tiên, thấy nhánh và tệp chưa theo dõi, mở được diff cho tệp đã stage. Đã mở Văn phòng mẫu ở `localhost:5187` với profile riêng trong `test-install/van-phong-mau`. Cả luồng đọc tệp, sửa tệp và Git phát hiện đều có mẫu để xem.
  - Bằng chứng: `renders/final-onboarding.png`, `renders/final-onboarding-agent.png`, `renders/verify-onboarding.json`, `renders/sample-office-activity.png`, `renders/sample-office-diff.png`, `scripts/verify-characters.mjs` (lệnh `onboarding`, `activity-diff`).
- [x] **A6. Cài đặt.** Tên giám đốc (lưu + báo đã lưu), đồ họa 3D (Tự động / Thấp / Trung bình / Cao + tuỳ chọn nâng cao, xem G7), danh sách mục tiêu (mở xem / tạm dừng / gắn repo / bỏ theo dõi), bảng tính năng theo agent, đường dẫn dữ liệu. Cuộn mượt, focus trap, Esc đóng.
  - Kết quả: đã kiểm trên Tauri/WebView2 ở DPI 125% với hồ sơ riêng trên ổ E. Enter lưu tên và cập nhật bảng tên trong cảnh. Bốn mức đồ họa và các tùy chọn FPS, bóng đổ, phản chiếu mặt nước, độ phân giải có hiệu lực ngay. Tải lại WebView giữ tên và cấu hình trong SQLite. Đã kiểm mở xem, tạm dừng, gắn repo và bỏ theo dõi. Tab và Shift+Tab quay vòng, Esc đóng và trả focus, bảng tính năng cuộn được bằng bàn phím. Đã mở ảnh xác nhận. G7 còn nghiệm thu tự thích ứng theo FPS, tinh giản chi tiết theo mức và đo tài nguyên.
  - Bằng chứng: `renders/verify-settings-a6.json`, `renders/final-settings-general.png`, `renders/final-settings-graphics.png`, `renders/final-settings-targets.png`, `renders/final-settings-connections.png`, `renders/settings-a6-river-performance.png`, `renders/settings-a6-river-high.png`.
- [x] **A7. Trình xem diff.** Chữ mono dễ đọc, màu thêm/xoá có độ tương phản, tên tệp + nhánh + nguồn (`Agent báo` / `Git phát hiện · chưa xác định agent`), nút đóng, cuộn dài, tệp nhị phân/quá lớn có thông báo. Mở khi dữ liệu đang cập nhật không giật camera.
  - Kết quả: kiểm diff có cả dòng thêm và xoá, cuộn dài, focus trở lại sự kiện sau Esc. Vị trí camera giữ nguyên qua một lần tự làm mới khi diff mở. Đã kiểm tệp nhị phân, bản xem trước giới hạn 40 KB cho tệp lớn đã theo dõi và tệp mới, đang tải, tệp đã hết thay đổi, đường dẫn repo lỗi và mất kết nối. Các kiểm thử chạy với repo và profile riêng trên ổ E trong bản dev.
  - Bằng chứng: `renders/final-diff.png`, `renders/final-diff-*.png`, `renders/verify-activity-diff.json`.
- [x] **A8. Bảng LED & Nhật ký.** Lọc theo mục tiêu; tìm kiếm; lọc loại (tệp/lệnh/trình duyệt) và nguồn (Agent báo/Git phát hiện); bấm tên tệp → diff. Bảng LED 3D và panel cùng dữ liệu.
  - Ghi riêng thao tác đọc và sửa tệp từ log. Mỗi thay đổi phải có nguồn `Agent báo` hoặc `Git phát hiện · chưa xác định agent`. Hiện nút **Xem diff** ngay ở mục có diff; khi chỉ có thao tác đọc thì hiện đường dẫn và sự kiện tương ứng.
  - Kết quả: đã kiểm bộ lọc loại, nguồn và đổi mục tiêu khi đang tìm. Tìm được tiêu đề tiếng Việt theo chữ thường hoặc hoa. Tìm tên tệp có dấu `%` chỉ trả về tên chứa đúng ký tự đó. Mở diff từ sự kiện sửa và từ danh sách tệp Git. Sự kiện chỉ đọc giữ đường dẫn. LED 3D và bảng bên hiển thị cùng nhánh, tệp gần nhất và nguồn. Nhân vật còn che một phần chân bảng ở góc nhìn sát (C11).
  - Bằng chứng: `renders/final-activity-filtered.png`, `renders/final-led-scoped.png`, `renders/verify-activity-diff.json`, `renders/verify-monitoring.json`.
  - Theo dõi trực tiếp đã kiểm trên Windows: Nhật ký có nguồn Hệ thống tệp riêng cho lần lưu và đường dẫn biến mất trong repo đã thêm, kể cả lần lưu đưa tệp về đúng `HEAD`. Model, phiên và thao tác đọc/sửa vẫn do connector xác nhận. Quan sát tệp không gán người hay agent. Các sự kiện cũ không trỏ nhầm tới diff của lần sửa hoặc xóa sau.
  - Bằng chứng: `renders/final-realtime-activity.png`, `renders/final-realtime-files.png`, `renders/final-realtime-git.png`, `renders/verify-realtime.json`.
  - Codex Desktop: đã đối chiếu phiên thật đang thực hiện công việc trong CrewDeck. Sau khi ưu tiên lịch sử lượt chạy cục bộ ở chế độ chỉ đọc, app nhận đúng phiên đang chạy dù Windows vẫn báo mốc sửa tệp rollout cũ. Hai mục tiêu cùng trỏ vào phiên đã xác nhận hiển thị một avatar. Kiểm thêm phiên ghim và sự kiện hoàn tất mới hơn dữ liệu SQLite bằng fixture.
  - Bằng chứng: `renders/final-codex-live.png`, `renders/verify-codex-live.json`, `renders/verify-monitoring.json`.
- [x] **A9. Đủ 4 trạng thái** ở mỗi panel (Tổng quan, Agent, LED, Nhật ký, Diff): đang tải · trống (có hướng dẫn việc kế tiếp) · lỗi (nguyên nhân + cách xử lý) · mất kết nối (server dừng; tự thử lại; báo "mất tín hiệu"). Chụp 4 ảnh `final-state-*.png`.
  - Cách kiểm: tắt `monitor.mjs` để mô phỏng mất kết nối; dùng đường dẫn repo sai để mô phỏng lỗi.
  - Kết quả: đã kiểm bốn trạng thái trên cả năm bề mặt bằng bản dev với hồ sơ riêng. Kiểm phản hồi HTTP 503, thư mục Git thiếu, dừng và khởi động lại máy chủ. Khi có tín hiệu lại, Diff tự tải đúng tệp đang mở. Ảnh đã được mở để kiểm tra.
  - Bảng LED 3D có khung graphite và nẹp gỗ, làm nổi bật tệp mới nhất, nguồn ghi nhận và trạng thái Git. Nhánh và commit nằm chung một cột. Vị trí đứng mặc định tránh che chữ, phím E mở đúng panel và nút Xem diff mở đúng tệp trên bảng. Kiểm lối đi thực tế thuộc C11.
  - Bằng chứng: `renders/final-led-scoped.png`, `renders/verify-a9-panels.png`, `renders/verify-a9-diff.png`, `renders/verify-app-states.json`, `renders/verify-activity-diff.json`.
- [x] **A10. Bàn phím & truy cập.** Mọi điều khiển Tab được theo thứ tự hợp lý, focus ring thấy rõ, `Esc` đóng dialog, `Ctrl+,` mở Cài đặt, `E` tương tác, `aria-label` đủ, tương phản chữ ≥ 4.5:1, tôn trọng `prefers-reduced-motion`.
  - Kết quả: đã kiểm Tab và Shift+Tab, vòng focus trong các hộp thoại, Esc trả focus, Ctrl+, mở Cài đặt, E mở bảng LED và Space bấm nút di chuyển khi mô phỏng thiết bị cảm ứng, trong cửa sổ Tauri/WebView2 với hồ sơ riêng. Làm mới Tổng quan và đổi loại mục tiêu giữ focus. Đã kiểm tên điều khiển qua cây trợ năng. Tương phản thấp nhất của chữ và placeholder HTML trong các giao diện lấy mẫu là 5,36:1, gồm cả lớp phủ trước nền 3D sáng.
  - Giả lập `prefers-reduced-motion` trong WebView2 làm camera chuyển ngay đến góc đã chọn, bỏ hiệu ứng nút và giữ cảnh tĩnh khi nhàn rỗi. Đã so hai ảnh vùng cảnh cách nhau 900 ms và bấm phím di chuyển trong chế độ đó. Đã mở ảnh các vòng focus để kiểm tra.
  - Bằng chứng: `renders/verify-accessibility-a10.json`, `renders/final-a10-onboarding.png`, `renders/final-a10-settings.png`, `renders/final-a10-agent-wizard.png`, `renders/final-a10-diff.png`, `renders/final-a10-phone.png`, `renders/final-a10-move-focus.png`.
- [x] **A11. Cửa sổ & DPI.** Kích thước tối thiểu hợp lý (~1100×680), phóng to/thu nhỏ, DPI 100/125/150%, panel thu gọn khi cửa sổ hẹp.
  - Kết quả: kiểm cửa sổ Tauri thật ở DPI 125%. Vùng nội dung nhỏ nhất là 1100×680 (1375×850 điểm ảnh vật lý), phóng to, thu nhỏ và khôi phục đều hoạt động. Khi thu qua 1180 px, panel tự đóng và trả focus nếu focus đang ở panel. Mở lại bằng thanh chức năng giữ nguyên chiều rộng cảnh và chừa thanh camera. Đã mở ảnh để kiểm tra.
  - Đã kiểm bổ sung ở DPI Windows thật 100% (96 DPI) và 150% (144 DPI). Vùng nội dung tối thiểu là 1100×680 ở cả hai mức, ứng với 1100×680 và 1650×1020 điểm ảnh vật lý. Đã kiểm tự thu panel, mở lại panel, phóng to, thu nhỏ, khôi phục và bộ đệm 3D. Đã mở xem ảnh ở cả hai mức và xác nhận Windows hiện ở 125%.
  - Bằng chứng: `renders/verify-window-dpi-a11.json`, `renders/final-a11-min-native.png`, `renders/final-a11-max-native.png`, `renders/final-a11-overlay-native.png`, `renders/final-a11-settings-native.png`, `renders/final-a11-scale-100.png`, `renders/final-a11-scale-125.png`, `renders/final-a11-scale-150.png`.
  - Bằng chứng DPI thật bổ sung: `renders/verify-a11-real-100.json`, `renders/verify-a11-real-150.json`, `renders/final-a11-real-100-*.png`, `renders/final-a11-real-150-*.png`.
- [x] **A12. Nhãn nổi 3D không chồng nhau.** Thuật toán giãn/ẩn bớt theo khoảng cách + va chạm màn hình; chỉ nhãn gần/được chọn hiện đủ; tên model đầy đủ khi rê/chọn (tooltip), rút gọn có chủ ý khi chật. Ở view phòng giám đốc không còn nhãn tầng dưới đè lên nhân vật.
  - Kết quả: kiểm trên Tauri/WebView2 với tám agent thử và tên model dài. Nhãn gần có dòng model riêng, nhãn xa hoặc thiếu chỗ thu gọn. Tooltip giữ nguyên tên model, focus bằng bàn phím và chọn agent mở nhãn đầy đủ. Đã kiểm hộp bao không chồng nhau hoặc lấn panel tại 1440×900 và 1100×680, kể cả lúc chuyển góc nhìn. Góc phòng giám đốc ẩn toàn bộ nhãn tầng dưới. Đã mở xem ảnh.
  - Bằng chứng: `renders/verify-a12-labels.json`, `renders/a12-labels-before.png`, `renders/final-a12-dense.png`, `renders/final-a12-keyboard.png`, `renders/final-a12-selected.png`, `renders/final-a12-compact.png`, `renders/final-a12-director.png`.
- [x] **A13. Nhất quán thị giác.** Một bảng token (màu, bán kính, bóng, cỡ chữ, khoảng cách) dùng ở onboarding, dock, dialog, nhãn 3D. Font Manrope hiển thị đúng tiếng Việt có dấu.
  - Đã mở và xem `renders/final-a13-onboarding.png`, `renders/final-a13-dock-pins.png`, `renders/final-a13-dock-minimum.png`, `renders/final-a13-settings.png` và `renders/final-a13-settings-minimum.png`. Kiểm WebView2 ở 1440×900 và 1100×680 CSS, DPI 125%, không tràn ngang ở các vùng đã kiểm. Chữ nội dung và chữ trên nút chính đạt tỷ lệ tương phản từ 6,89:1 ở các nền kiểm thử.
  - `renders/verify-a13-tokens.json` ghi font thực tế của các nhãn và mẫu tiếng Việt gồm chữ hoa, chữ thường, dấu rời và ký hiệu ₫. Manrope phục vụ từ một tệp WOFF2 cục bộ ~29 KB. Chạy lại kiểm tra nhãn A12 sau khi đổi font.
- [x] **A14. Tiếng Việt.** Mọi chuỗi UI đúng chính tả, không lẫn tiếng Anh thừa, không bị cắt dấu.
  - Dùng nhất quán các nhãn “Trợ lý AI”, “Kho mã”, “Mô hình”, “Xem thay đổi” ở giao diện và thông báo. Giữ tên sản phẩm, tên kênh kết nối, mã kỹ thuật, dữ liệu gốc của Git và câu quy nguồn đã chốt. Khi cần rút gọn chữ trên bảng 3D, giữ nguyên cả ký tự và dấu của nó.
  - Đã mở và xem ảnh `renders/final-a14-*.png` từ WebView2 ở kích thước 1100×680 CSS và màn hình Windows 125%. Ảnh bao gồm thiết lập lần đầu, bảng trợ lý, bảng LED, thay đổi trong tệp, nhật ký, danh sách kiểm tra, cài đặt, điện thoại và màn hình thông tin trong cảnh 3D. Kết quả kiểm tra vùng chữ, độ tràn ngang và nội dung nhãn trong `renders/verify-a14-vietnamese.json`.
- [ ] **A15. Trò chuyện và điều phối.** Từ CrewDeck chọn đúng agent, kênh (App Server/Gateway và CLI), repo và chế độ phiên (phiên mới hoặc tiếp tục phiên đang theo dõi) để gửi prompt và đọc phản hồi. Theo dõi log vẫn dùng được với phiên chỉ đọc. Hiện khả năng gửi, chen chỉ dẫn và dừng theo kênh của mỗi nền tảng. Không chuyển sang phiên khác nếu kết nối phiên đang theo dõi thất bại.
  - Kết quả thực tế: Đã tích hợp đủ 5 nguồn (**Codex**, **Claude Code**, **Antigravity**, **OpenCode**, **Hermes Agent**) kèm connector đọc phiên cục bộ chỉ đọc cho **OpenCode** (`opencode.db`). Giao diện mở chat cho phép chọn cả **Kênh** (`App Server / Gateway HTTP` và `CLI`) lẫn **Phiên** (`Phiên mới trong CrewDeck` và `Tiếp tục phiên đang theo dõi`): Codex (`app-server` mới/`proxy` + `codex exec`/`exec resume`), Claude Code (`claude` CLI + `--resume`; báo rõ Claude Desktop chưa mở App Server), Antigravity (`ConversationService` `CreateConversation`/`GetConversation` + `agy` CLI `--conversation`), OpenCode (`opencode run --attach` nối `opencode serve` + `opencode run --format json --session`), Hermes (`Gateway HTTP` + `hermes chat --json --session`). Trên máy hiện nhận diện thực tế **Codex** (`codex.exe` từ gói `OpenAI.Codex`, sẵn sàng cả `App Server` và `CLI`), **Claude Code** (`claude.exe`, `CLI`), **OpenCode** (`opencode.exe` `CLI` + kết nối thật `opencode.db` `opencode/big-pickle`, 1 phiên) và **Antigravity** (`ConversationService` `App Server`). Đã kiểm toàn bộ hợp đồng 5 nguồn × 2 kênh × 2 chế độ phiên bằng fixture, kiểm CORS/same-origin, và mở xem ảnh UI mới (`final-agent-chat-providers.png`, `final-chat-phone.png`, `final-chat-computer.png`). Còn chờ gửi lượt chat thật end-to-end với Claude Code CLI, OpenCode CLI/serve, Antigravity App/CLI và Hermes.
  - Bằng chứng: `renders/final-agent-chat-providers.png`, `renders/final-agent-chat-compose.png`, `renders/final-chat-phone.png`, `renders/final-chat-computer.png`, `renders/verify-agent-chat.json`.
  - Kiểm lại trên Windows: nhận được phản hồi thật ở phiên mới qua Codex App Server, Codex CLI, OpenCode CLI và OpenCode App Server. Nối được đúng mã phiên đã theo dõi và có phản hồi thật qua Codex CLI và cả hai kênh OpenCode. Chạy trên kho thử riêng ở ổ E. Bằng chứng `renders/verify-a15-live.json` và `renders/verify-a15-observed.json`.
  - Đã sửa lỗi có thể chọn phiên thuộc kho mã khác hoặc đổi sang mã phiên mới khi nhật ký cập nhật. WebView2 ở 1100×680 hiển thị các thao tác theo kênh và giữ lựa chọn khi phiên cũ bị từ chối. Đã xem `renders/final-a15-app-server.png`, `renders/final-a15-other-repo.png`, `renders/final-a15-stale-session.png`, `renders/final-a15-phone-capabilities.png`. Bài kiểm tra HTTP và giao diện: `node scripts/verify-agent-chat.mjs`, `renders/verify-a15-selection.json`.
  - Còn chờ nghiệm thu: Codex App Server chưa có kênh điều khiển cho phiên đang theo dõi trong bài thử. Claude Code CLI chưa đăng nhập. Môi trường này chưa có kênh Antigravity hoặc Hermes sẵn sàng để gửi thử.
- [x] **A16. Khung thiết bị khi trò chuyện trong văn phòng.** Điện thoại có thân máy dọc và viền màn hình. Máy tính ở bàn giám đốc có màn hình ngang, viền và chân đế. Nội dung chat nằm bên trong vùng màn hình của từng thiết bị. Khi mở lên, phải nhận ra ngay đó là điện thoại hay máy tính. Chụp và kiểm tra ảnh của cả hai khung trước khi đánh dấu đạt.
  - Kết quả thực tế: Điện thoại (`P`) hiển thị trong thân máy dọc có nút nguồn/âm lượng, viền màn hình, thanh trạng thái/camera và thanh điều hướng đáy; máy tính ở bàn giám đốc (`M`) hiển thị trong màn hình ngang có webcam, cằm màn hình (`CREWDECK` + đèn LED), cổ đứng và chân đế nằm gọn trong khung nhìn. Nội dung chat nằm trọn bên trong vùng màn hình của cả hai thiết bị và giữ nguyên cùng một phiên khi chuyển đổi giữa `P` và `M` (cả khi đóng/mở lại lẫn chuyển trực tiếp bằng nút hoặc phím tại bàn giám đốc). Tự động chọn nguồn khả dụng đầu tiên khi mở không chỉ định agent, và giữ nguyên hộp thoại không khung khi mở từ bảng Agent. Đã kiểm tự động bằng `verify-agent-chat.mjs`, `verify-characters.mjs chat-devices`, `verify-characters.mjs chat-ui` và mở ảnh trực tiếp để xác nhận.
  - Bằng chứng: `renders/final-chat-phone.png`, `renders/final-chat-desk-entry.png`, `renders/final-chat-computer.png`, `renders/final-agent-chat-providers.png`, `renders/final-agent-chat-compose.png`.
- [ ] **A17. Ứng dụng trên điện thoại và máy tính trong CrewDeck.** Trau chuốt cả hai khung thiết bị. Điện thoại có màn hình chính và biểu tượng **Nhắn tin**, **Nghe nhạc**, có chỗ thêm ứng dụng. Máy tính ở bàn giám đốc có thanh chuyển giữa hai ứng dụng và trình phát nhạc ngay trong màn hình ngang.
  - **Nhắn tin** mở luồng trò chuyện với agent hiện có và giữ phiên khi quay về màn hình chính rồi mở lại.
  - **Nghe nhạc** cho dán liên kết từ YouTube, Apple Music, Spotify, SoundCloud và các nguồn tương thích khác. Có nút phát, tạm dừng và chỉnh âm lượng trên thiết bị.
  - Nút X thu gọn ứng dụng nghe nhạc, tiếp tục phát trong CrewDeck. Trình phát góc phải có dạng viên thuốc lấy cảm hứng từ Dynamic Island, hiện nội dung đang phát cùng nút tạm dừng/phát lại và dừng hẳn. Bấm vào tên để bung nút mở lại, tua ±10 giây và chuyển mục trước/sau khi có hàng đợi. Điện thoại và máy tính dùng cùng một phiên nghe nhạc.
  - Đã kiểm trên Tauri/WebView2 với tệp WAV phục vụ qua HTTPS. Nút X trên điện thoại và Esc trên máy tính giữ nguyên nguồn và thời gian phát. Kiểm viên thuốc thu gọn/bung ra, tạm dừng, tua, mục kế/trước, mở lại và dừng. Đã xem `renders/final-media-island-states.jpg`; log `renders/verify-media-dock.json`. Kiểm thêm nguồn YouTube thật trong `renders/verify-media-dock-youtube.json`. Apple Music, Spotify và SoundCloud vẫn dùng nút phát trên trình phát của dịch vụ.
  - Cách kiểm: mở từng ứng dụng bằng biểu tượng và quay lại màn hình chính. Kiểm mở lại đúng phiên nhắn tin. Thử liên kết phát được từ từng nguồn nhạc đã nêu, xác nhận nghe được tiếng và dùng được các nút điều khiển. Báo rõ nếu liên kết không hỗ trợ phát trong CrewDeck hoặc cần đăng nhập.
  - Đã xem ảnh Tauri/WebView2 ở 1100×680, DPI 125%: `renders/final-device-phone-home.png`, `renders/final-device-phone-music.png`, `renders/final-device-computer-messages.png`, `renders/final-device-computer-playing.png`. Nhắn tin giữ phiên và bản nháp khi về màn hình chính hoặc chuyển ứng dụng. Tệp âm thanh HTTPS đã phát trên cả hai thiết bị. `renders/verify-a17-phone.json`, `renders/verify-a17-streams.json` và `renders/verify-device-media.json` ghi kết quả kiểm các trình phát. Còn nghiệm thu điều khiển âm lượng và nghe trên từng dịch vụ nhúng; Spotify và Apple Music có thể giới hạn ở bản nghe thử trước khi đăng nhập.

## B. Nhân vật
- [x] **B1. Giám đốc trông như người** (da, tóc, sơ mi/vest, quần, giày), không còn vỏ robot đen-vàng bóng của `Xbot`. Ảnh `final-walk.png`.
  - Giám đốc mặc đồ công sở vừa vặn, tay không cầm cặp táp. Dùng nhân vật có bộ xương và trọng số da được thiết kế cho chuyển động. Kiểm cận vai, khuỷu, bàn tay và gối lúc đi, ngồi và đứng dậy.
  - Kết quả: avatar low-poly có rig sẵn, mặc vest, tay trống, hình dáng ổn định trong ảnh đi. Kiểm chuyển động đi, ngồi và đứng đầy đủ ở B3/B5/B20.
  - Bằng chứng: `renders/final-walk.png`, `renders/final-walk-side.png`, `renders/verify-office-director.png`.
- [x] **B2. Mỗi agent một ngoại hình** (tóc, màu da, màu áo, phụ kiện) ổn định giữa các lần mở app, khớp với màu nhận diện agent trên nhãn.
  - Kết quả: Tạo bộ chọn ngoại hình tất định theo ID/nguồn trong `agent-appearance.mjs` (8 màu nhận diện riêng biệt, 5 tông da, 6 màu tóc, 4 màu quần và phụ kiện gắn xương: kính, tai nghe chụp đầu, đồng hồ, tai nghe vòng cổ; tự tránh đeo trùng phụ kiện có sẵn trên mesh). Áp dụng đồng nhất màu áo/cà vạt trên mô hình 3D (`CanvasTexture` riêng theo từng thực thể), viền trái nhãn nổi 3D (`.agent-pin`), dải màu đầu màn hình bàn làm việc và thẻ trợ lý ở dock phải (`.agent-card`). Thử nghiệm 5 agent (gồm cả 2 agent cùng nguồn Codex) xác nhận cả 5 có ngoại hình và màu nhận diện khác nhau, giữ nguyên 100% sau khi tải lại (`persistedIdentically: true`), đã mở xem toàn bộ ảnh toàn cảnh, dock và cận cảnh chính diện cả 5 nhân vật.
  - Bằng chứng: `renders/final-b2-agents-lineup.png`, `renders/final-b2-dock.png`, `renders/final-b2-closeup-1.png`..`final-b2-closeup-5.png`, `renders/verify-b2-appearances.json`.
- [x] **B3. Đi bộ tự nhiên.** Xoay thân mượt theo hướng đi, tăng/giảm tốc, tốc độ clip khớp tốc độ di chuyển (không trượt chân), dừng không giật.
  - Kết quả: Bổ sung gia tốc/giảm tốc vận tốc mượt, tắt rung/trượt tại chỗ khi chạm tường, nội suy góc xoay thân độc lập nhịp khung hình (`dampAngle`) cho cả giám đốc và agent, chuyển tiếp mượt giữa đoạn đường và tự khớp `timeScale` của clip `walk` theo tốc độ di chuyển thực tế và độ dài sải chân từng mô hình (`walkRefSpeed`). Thử nghiệm `b3-walk`: giám đốc tăng tốc `1.44 → 1.76 → 1.82 → 1.85 m/s`, rẽ 90° (`1.571 rad`, bước góc tối đa `0.478 rad`), giảm tốc dừng êm (`0.32 → 0.06 → 0 m/s`), sai số khớp sải chân `maxCruiseStrideErr: 0.041`; agent đi dạo đạt `1.45 m/s` với `walkScale: 1.268` (`walkRefSpeed: 1.144`). Kiểm tra hồi quy `seat-exit` đạt 6/6 (`clear: true`). Đã mở xem ảnh `final-b3-walk-midstride.png`, `final-b3-walk-turn.png`, `final-b3-walk-stop.png` và `final-b3-agent-walk.png` (ghi nhận thêm chi tiết đai tai nghe vòng cổ ở `Codex Idle 1` hơi nhô phía sau gáy khi nhìn gần để chỉnh thêm ở B12/B17).
  - Bằng chứng: `renders/final-b3-walk-midstride.png`, `renders/final-b3-walk-turn.png`, `renders/final-b3-walk-stop.png`, `renders/final-b3-agent-walk.png`, `renders/verify-b3-walk.json`, `renders/verify-seat-exit.json`.
- [x] **B4. Tư thế ngồi đúng**, chụp cận `final-pose-*.png`:
  - làm việc: hông trên mặt ghế, lưng thẳng nhẹ, tay trên bàn phím, mắt nhìn màn hình, gõ phím;
  - chơi game: hai tay cầm tay cầm phía trước (sửa lỗi dang tay ở ảnh người dùng gửi);
  - ngủ gục: đầu gục, tay thả/đặt bàn;
  - xem phim: ngả sofa, mặt hướng TV;
  - pha cà phê: đứng trước máy, tay cầm ly, uống.
  - Đã mở xem ảnh góc chéo và góc ngang của cả năm tư thế trên Tauri/WebView2. Thu mép đệm sofa để hai cẳng chân ở phía trước đệm khi ngả người xem TV. Kiểm tra rời hai sofa bằng phím E, WASD và nhấp sàn đạt 6/6.
  - Bằng chứng `renders/final-pose-{work,game,nap,movie,coffee}.png`, các ảnh `-side.png` tương ứng và `renders/verify-seat-exit.json`. Kiểm lại tư thế xem phim khi đổi mẫu sofa ở C18.
- [x] **B5. Chuyển tiếp** đứng → ngồi → đứng, đi tới ghế rồi quay lưng ngồi xuống, đẩy ghế nhẹ; không teleport.
  - Giám đốc đã có chuyển động tới ghế, quay người, ngồi và đứng dậy. Đã mở xem `renders/b5-seat-transitions.jpg`. Kiểm rời hai sofa bằng E, WASD và nhấp sàn đạt 6/6 trong `renders/verify-seat-exit.json`.
  - Agent đã kiểm bốn chặng giữa bàn làm việc, sofa và ghế gaming trên WebView2. Mỗi chặng có pha đứng dậy và ngồi xuống, ghế dịch khoảng 7,5 cm rồi về vị trí ban đầu. Đã mở xem `renders/b5-agent-seat-review.jpg`; kết quả đo trong `renders/verify-agent-seat.json`.
  - Giám đốc đã kiểm 67 lượt tiếp cận và rời 16 chỗ ngồi, gồm 8 lượt phải vòng qua vật cản. Bổ sung ghế sau bàn giám đốc và kiểm vị trí ngồi từ góc chéo và góc ngang. Đã mở xem `renders/b5-director-seat-review.jpg`; số liệu trong `renders/verify-seat-exit.json`.
- [x] **B6. Đi theo lối, tránh nội thất.** Chạy 20 lộ trình ngẫu nhiên giữa bàn–pantry–sofa–góc game; không xuyên bàn/ghế/tường/kính; không kẹt.
  - Tái dùng bộ tìm đường theo vật cản cho agent, có thêm vùng tránh ghế, đôn và ghế bar. Đã kiểm trên WebView2 với 24 lượt đi và về xáo trộn theo seed cố định, từ 12 bàn đến pantry, sofa và góc gaming, mỗi khu 8 lượt. Tất cả về đúng bàn, không ghi nhận va vào vùng cản trong các khung hình đi bộ. Kiểm hồi quy `agent-seat` và `seat-exit` đạt. Đã mở xem `renders/b6-route-review.jpg`; số liệu trong `renders/verify-agent-routes.json`.
- [x] **B7. Hoạt động lúc rảnh** (pha cà phê, ngủ gục, xem phim, chơi game) chọn ngẫu nhiên, thời lượng/thời điểm lệch nhau giữa các agent, không đồng bộ như robot.
  - Kiểm trên WebView2 với sáu agent được nguồn xác nhận rảnh và ba agent ở các trạng thái khác, hai lượt mô phỏng 5 phút với seed cố định. Mỗi lượt quan sát đủ bốn hoạt động; chỉ agent rảnh tham gia. Sáu thời điểm bắt đầu khác nhau trong mỗi lượt. Các hoạt động hoàn tất kéo dài 14,16–23,92 giây tính từ lúc đến nơi, không trùng chỗ ở quầy cà phê, góc gaming hoặc hai ghế sofa. Đã mở xem `renders/b7-leisure-review.jpg`; số liệu trong `renders/verify-agent-leisure.json`.
- [x] **B8. Có tín hiệu việc mới** → kết thúc hoạt động đang dở (đứng dậy, đặt ly xuống…), đi về bàn, ngồi, gõ phím; đèn bàn/màn hình bật.
  - Kiểm trên WebView2 bằng cập nhật trạng thái `working` qua `syncAgents` trong năm tình huống: đang uống cà phê, ngủ tại bàn, xem phim, chơi game và đang đi tới khu nghỉ. Cà phê có pha đặt ly trước khi đi; hai ca ghế ngoài bàn có pha đứng dậy. Agent về đúng bàn, tiếp tục hoạt ảnh gõ phím, đèn báo bàn và màn hình sáng khi vào chỗ. Kiểm thêm tín hiệu lặp trong khi quay về. Đã mở xem `renders/b8-return-to-work-review.jpg`; kết quả trong `renders/verify-agent-return-to-work.json`.
- [x] **B9. Trung thực trạng thái.** Chỉ "rảnh" khi nguồn xác nhận. Chỉ có thời điểm cuối → "Hoạt động gần nhất". Không dữ liệu → "Chưa có tín hiệu". Có test cho cả 3 trường hợp.
  - Đã chạy lại kiểm tra parser ba nguồn với log cô lập cho bốn trạng thái và đọc nguồn cục bộ thật (`renders/verify-monitoring.json`). Kiểm WebView2 nối API với log Codex cô lập qua sáu bước, gồm file trống và tin nhắn mới sau khi lượt trước đã xong. Đối chiếu API, nhãn 3D và thẻ trợ lý, đã mở xem `renders/b9-agent-status-review.jpg`. Kết quả trong `renders/verify-agent-status.json`.
- [ ] **B10. Tên giám đốc** hiện trên nhãn nhân vật + bảng tên phòng giám đốc; đổi trong Cài đặt cập nhật ngay cả hai nơi.
- [ ] **B11. Mỗi agent có bàn + màn hình riêng**; màn hình/đèn bàn/bảng việc phản ánh dữ liệu thật nhận được (tên task, model nếu có).

### B+. Cải thiện nhân vật & tiểu tiết cầm nắm / ngồi / nằm / gõ phím (người dùng yêu cầu bổ sung)
Mỗi mục chụp cận cảnh (góc trước + góc nghiêng) và mở ảnh xem; không tick nếu chỉ chạy script.
- [ ] **B12. Cải thiện hình dáng nhân vật:** tỉ lệ cơ thể người thật (đầu/vai/tay/chân), có khuôn mặt (mắt, mày, mũi/miệng đơn giản), cổ, tai, tóc có khối, bàn tay có ngón (hoặc ít nhất ngón cái + bàn tay khum), giày có đế, trang phục có nếp (áo sơ mi, vest, váy/quần). Không còn khối hộp hay hình trụ rời nhau; khớp vai, khuỷu, gối, hông không lộ khe hở khi cử động.
- [ ] **B13. Gõ phím:** hai bàn tay đặt đúng trên bàn phím, cổ tay hơi nâng, các ngón nhịp theo kiểu gõ (luân phiên, tốc độ thay đổi, thỉnh thoảng dừng nghĩ rồi gõ tiếp); đầu nhìn màn hình, thỉnh thoảng gật/nghiêng; thỉnh thoảng với tay cầm chuột, cuộn.
- [ ] **B14. Cầm nắm:** tay cầm ly cà phê (ngón quấp quanh quai/thân ly, đưa lên miệng uống rồi hạ xuống), cầm tay cầm game (hai tay khum, ngón cái bấm nút, tay cầm nằm trong tay chứ không lơ lửng), cầm điện thoại, cầm tài liệu/sổ, cầm chuột. Vật cầm gắn xương bàn tay, không xuyên thân.
- [ ] **B15. Ngồi:** mông trên mặt ghế (không lún, không lơ lửng), đùi song song mặt ghế, bàn chân chạm sàn hoặc gác bệ, lưng áp/ngả nhẹ tựa lưng, khoảng cách bụng–mép bàn hợp lý, ghế xoay/lùi khi đứng dậy hoặc ngồi xuống; đầu gối không xuyên bàn.
- [ ] **B16. Nằm/ngả:** ngủ gục trên ghế (đầu ngả, vai chùng, tay buông hoặc gối đầu lên tay trên bàn, nhịp thở nhẹ); nằm dài/ngả người trên sofa khi xem phim (lưng tựa, chân gác, hoặc co chân); không xuyên đệm sofa/tựa lưng.
- [ ] **B17. Đứng & di chuyển:** vung tay đi bộ ngược pha với chân, tay không xuyên thân, xoay đầu nhìn theo hướng đi, dừng thì thả lỏng (thở nhẹ, đổi chân, nhìn quanh); đứng trước máy pha cà phê tay thao tác nút/cần; đứng đọc bảng LED ngẩng đầu, tay chống hông hoặc khoanh tay.
- [ ] **B18. Biểu cảm & cử chỉ nhỏ:** chớp mắt, gật đầu "agree", lắc đầu, vươn vai, ngáp, xoay cổ, xoa mặt khi rảnh; mỗi agent có thói quen khác nhau; tần suất ngẫu nhiên.
- [ ] **B19. Giám đốc khác agent:** dáng đi tự tin, khi đến gần agent có cử chỉ chào/nhìn màn hình, khi ngồi ghế phòng giám đốc tay đặt lên bàn/chuột.
- [ ] **B20. Kiểm tra va chạm cơ thể–đồ vật:** quay camera 360° quanh từng tư thế, không xuyên bàn/ghế/sofa/màn hình/ly; mỗi tư thế có ảnh cận `final-pose-*.png` (làm việc, gõ phím, chơi game, ngủ gục, xem phim, cà phê, đứng đọc LED, đi bộ).
- [ ] **B21. Hiệu năng nhân vật:** dùng chung bộ xương/clip, ≤ vài chục draw call mỗi nhân vật, hoạt ảnh xa tự giảm tần suất cập nhật; không làm tụt FPS ở mức Thấp (xem G7).

## C. Nội thất & tiểu tiết văn phòng
(Mỗi mục: chụp ảnh cận và ảnh toàn cảnh, so với yêu cầu "văn phòng công nghệ mở".)

Thiết kế lại phòng họp kính (C3/C16), phòng giám đốc (C8/C22), khu ăn uống (C4/C17) và khu nghỉ ngơi (C5/C18). So sánh cùng góc trước và sau để kiểm bố cục, đường đi, vật liệu và công năng từng khu.
- [ ] **C0. Làm lại thẩm mỹ toàn bộ văn phòng 3D** theo yêu cầu người dùng. Rà lại từng khu từ sảnh vào, khu agent, phòng họp, phòng giám đốc, khu ăn uống, khu nghỉ ngơi đến lối đi và tầng lửng. Chỉnh cả phối cảnh tổng thể lẫn chi tiết cận như bảng tên, cửa kính, rèm, nội thất, vật liệu và đèn.
  - Thiết kế bảng tên văn phòng CrewDeck tại sảnh và bảng tên phòng giám đốc cùng một hệ nhận diện (C19/C22). Chữ dễ đọc ở tầm mắt trong cảnh ngày và đêm. Bảng phòng hiển thị đúng tên đã lưu trong Cài đặt.
  - Lượt C0 đầu tiên đã thống nhất hai bảng tên bằng nền xanh đậm, viền kim loại và dấu CrewDeck. Dời bảng phòng giám đốc vào ô gỗ cạnh cửa để cột không che phần tên khi nhìn từ chiếu nghỉ như trước. Đã mở xem ảnh trước/sau cùng góc, ban ngày và ban đêm trong `renders/c0-office-signage-review.jpg`. Còn kiểm góc tiếp cận khác và các hạng mục nội thất, khu ăn uống, khu nghỉ ngơi và rèm.
  - Lượt sửa theo ảnh người dùng: dùng logo CrewDeck từ chính `/favicon.svg`; bảng phòng có hai mặt ở tầm mắt, trên ô vách bên phải cửa. Đã mở xem ảnh từ chiếu nghỉ, phía trái và trong phòng ở cả cảnh ngày và đêm (`renders/c0-office-signs-review.jpg`). Thay mẫu bàn giám đốc bị dính ghế/ly bằng bàn ngang riêng, tâm ghế trùng trục bàn, ly đặt trên mặt bàn. Đã kiểm ngồi và xem ảnh góc trước/góc ngang trong `renders/c0-office-desk-review.jpg`.
  - Khu ăn uống và khu nghỉ ngơi có bố cục, vật liệu và ánh sáng phù hợp công năng (C17/C18). Kiểm lối vào từng khu, chỗ ngồi và khoảng đi lại từ góc nhìn nhân vật.
  - Nghiệm thu rèm thật theo các mục C16b/C16d/C16e. Kiểm ray/hộp rèm, chuyển động mở/đóng/nửa chừng, trạng thái lưu lại và thay đổi ánh sáng tại từng khu có rèm.
  - Chụp và mở xem ảnh trước/sau cùng góc cho từng khu, gồm ảnh toàn cảnh, ảnh cận bảng tên và nội thất, cùng ảnh rèm ở các trạng thái. Đối chiếu tương tác và đo hiệu năng theo C27 trước khi tích.
- [x] **C1. Cụm bàn** (≥3 cụm, hướng ngồi khác nhau, lối đi rõ): màn hình, bàn phím, chuột, đèn bàn, ly, cây mini, sổ tay, khay cáp, bảng tên bàn, hộc tủ.
  - Kiểm 12 bàn trong ba cụm, bốn hướng ngồi. Mỗi bàn có hai màn hình, giá đỡ chung và các vật dụng cơ bản. Vách cụm giữa gắn mép bàn, nhường lối phía ghế. Đã xem ảnh trước/sau, cận cảnh và đồ họa Thấp (`renders/c1-workstations-review.jpg`). Kiểm lại cả 24 tuyến agent, đường tiếp cận ghế và quay về bàn khi có việc mới đều đạt. Danh sách vật dụng từng bàn trong `renders/workstations-after.json`.
- [x] **C2. Ghế làm việc** có lưng lưới, tay vịn, trụ + 5 chân bánh xe, đúng tỉ lệ người; ghế không còn "xám trơ". Chân bàn dày hợp lý.
  - Thay đủ 12 ghế bằng mẫu đệm xanh xám, lưới thoáng, hai tay vịn và năm chân bánh đôi. Mặt ghế cao 45 cm. Chân bàn dày 46 × 50 mm. Đã xem ảnh trước/sau, cận chân ghế và tư thế ngồi trong WebView2 (`renders/c2-work-chair-review.jpg`). Các bài kiểm `seat-exit`, `agent-routes` và `agent-return-to-work` đều đạt. Thông số 12 ghế trong `renders/verify-work-chairs-after.json`.
- [x] **C3. Phòng họp kính:** bàn họp, ≥6 ghế, màn hình/TV, bảng trắng có nội dung, cửa kính mở được (`E`), kính có phản chiếu nhẹ.
  - Đã xem trước/sau từ hành lang, trong phòng và ở cửa mở (`renders/c3-overview-review.jpg`, `renders/c3-details-review.jpg`). Bàn gỗ có sáu ghế họp riêng, màn hình treo kèm camera/loa, bảng trắng có sơ đồ, biển Ba Son và vạch mờ trên kính. Đã dùng phím `E` và nhấp sàn trong app Tauri/WebView2 để mở cửa, đi vào, đóng cửa, xác nhận bị chặn và mở lại để đi ra (`renders/verify-meeting-door.json`).
- [x] **C4. Pantry:** máy pha cà phê (tương tác được), tủ lạnh, bồn rửa, kệ, ly/đĩa, bảng menu, bàn bar + ghế cao.
  - Đã mở xem ba góc trước/sau (`renders/c4-pantry-review.jpg`). Làm lại tủ dưới, mặt đá chừa lòng bồn, vòi, tủ lạnh hai ngăn, kệ ly/đĩa, bảng đồ uống, bàn bar và hai ghế có vòng gác chân. Kiểm trong app Tauri/WebView2, nhấp sàn từ cửa vào tới quầy, bấm `E` pha espresso, rồi đi giữa quầy và bàn bar (`renders/verify-pantry-coffee.json`, `renders/c4-pantry-coffee-review.jpg`). Đã kiểm lại tuyến cầu thang, phòng họp và 24 tuyến agent sau sửa đường đi tầng dưới.
- [ ] **C5. Góc thư giãn:** sofa, bàn trà, TV lớn phát hình, máy chơi game + tay cầm, tai nghe, bean bag/đèn sàn, dải LED nhấn; góc chơi game có bàn + ghế riêng.
- [ ] **C6. Trần:** hệ đèn hộp/dải, miệng gió, tấm tiêu âm, không trắng phẳng.
- [ ] **C7. Sàn & tường:** sàn gỗ + thảm theo khu, tường có tranh/poster/logo, kệ sách, cây xanh lớn, đồ trang trí; không mảng tường trống lớn.
- [ ] **C8. Phòng giám đốc (tầng trên):** bàn giám đốc đúng tỉ lệ (không bè), ghế da, laptop/giấy tờ, tủ sách, bộ sofa tiếp khách + bàn trà, thảm, tranh, đèn, bảng tên có tên động, tường LED gỗ; **kính/lan can nhìn xuống khu agent**; nhìn ra sông + cầu Ba Son.
- [ ] **C9. Cầu thang & sảnh:** cầu thang bậc thang đúng góc, lan can, sảnh thang máy kín ngoài cửa nam (Saigon Marina IFC), cửa mở/đóng được.
  - Đã dựng lại hai tấm kính thẳng theo mép thang, nối cao độ thang với chiếu nghỉ và sửa đường nhấp sàn qua cửa phòng giám đốc. Đã kiểm bộ điều khiển trên WebView2 với WASD, nhấp sàn từ lối vào, đổi đích giữa thang, đi xuống và cửa đóng/mở. Đã mở xem `renders/c9-stair-passage-review.jpg`; kết quả `renders/verify-office-stairs.json`. Phần sảnh thang máy còn mở.
- [ ] **C10. Ánh sáng & vật liệu:** nắng chiếu qua kính tạo vệt sáng, bóng đổ mềm, gỗ/kính/kim loại phân biệt rõ, ban đêm đèn nội thất bật và không quá tối/cháy sáng. Không z-fighting, không khe hở lưới.
- [ ] **C11. Bảng LED ở lối đi chung/khu điều hành**, giám đốc đi ngang thấy gợi ý `E` "Đọc bảng LED"; nội dung đọc được ở khoảng cách ~4m.
- [ ] **C12. Tỉ lệ:** cửa ~2.1m, bàn ~0.75m, ghế ~0.45m, trần ~3m; nhân vật ~1.7m so với nội thất.

### C+. Nâng cấp thẩm mỹ văn phòng & tiểu tiết đồ đạc (người dùng nhận xét: văn phòng đang xấu, thiếu tiểu tiết)
Quy trình cho mỗi khu: chụp "trước" → thêm chi tiết → chụp "sau" cùng góc → so sánh bằng mắt → mới tick. Tránh đặt đồ rải rác vô nghĩa: mỗi món phải có công năng và đúng vị trí.
- [ ] **C13. Phong cách tổng thể thống nhất:** chọn 1 bảng màu văn phòng công nghệ (gỗ sồi ấm + xám than + xanh ngọc nhấn của CrewDeck + trắng), vật liệu lặp lại có chủ ý; không còn mảng trắng phẳng, xám nhạt đơn điệu; có điểm nhấn màu ở từng khu.
- [ ] **C14. Khu bàn làm việc – chi tiết thật:** mỗi bàn hai màn hình, có giá đỡ màn hình, laptop, dock, tai nghe, ly/chai nước, bình giữ nhiệt, giấy note dán, sổ + bút, kệ tài liệu mini, ổ cắm/dây điện gọn, thùng rác dưới bàn, hộc tủ di động, vách ngăn tiêu âm giữa cụm, cây để bàn, bảng tên, hình/figure nhỏ. Mỗi bàn hơi khác nhau, không copy giống hệt.
  - Hiện trạng đã chụp và mở xem: 12 bàn, mỗi bàn một màn hình. Vách tiêu âm chắn một phần bàn và vùng ghế ở cụm giữa. Có góc tham chiếu tổng thể và ba góc cận lưu từ trước chỉnh sửa.
  - Bằng chứng ban đầu: `renders/workstations-before-*.png`, `renders/workstations-before.json`.
  - Sau lượt C1, đủ 24 màn hình. Mỗi bàn có laptop, dock, thùng rác, sổ, cây, bảng tên và khay cáp. Tai nghe, kệ tài liệu, bình giữ nhiệt và mô hình nhỏ bố trí luân phiên. C14 còn mở để kiểm cận phụ kiện ở cả 12 bàn. Đo cùng góc toàn cảnh trong bộ kiểm bằng WebView2: 435 draw call trước, 612 sau ở mức Cao, 498 ở mức Thấp. Chưa đo FPS/RAM của thay đổi này trên máy cấu hình mục tiêu.
- [ ] **C15. Ghế:** ghế công thái học có đệm lưng lưới, tay vịn, 5 chân bánh xe, màu hợp bảng màu (không xám trơ); ghế họp, ghế bar, ghế sofa đơn, ghế giám đốc da khác nhau rõ.
- [ ] **C16. Phòng họp kính:** khung kính mảnh + decal mờ ngang tầm mắt, bàn họp gỗ + ổ cắm âm bàn, ghế đều, màn hình lớn/TV treo, camera hội nghị, loa, bảng trắng có chữ/sơ đồ, đồng hồ, bảng tên phòng + màn hình đặt phòng ngoài cửa, rèm/roller blind.
  - C3 đã dựng khung và vạch mờ, cụm ổ cắm trên mặt bàn, sáu ghế, màn hình, camera, loa, bảng trắng và biển tên. Còn đồng hồ, màn hình đặt phòng và rèm.
- [ ] **C16b. Rèm & nắng ở phòng họp (người dùng yêu cầu bổ sung):**
  - Rèm cuộn (roller blind) hoặc rèm vải/lá sách ở các mặt kính phòng họp, có ray/hộp rèm, dây kéo hoặc thanh kéo, vải mờ cho ánh sáng xuyên qua nhẹ.
  - **Kéo rèm được:** mở/đóng/kéo nửa chừng bằng tương tác `E` ("Kéo rèm" / "Mở rèm"), có hoạt ảnh mượt (vải cuộn lên/xuống hoặc xếp nếp), nhân vật đứng gần đưa tay kéo; rèm nhớ trạng thái. Họp thì tự kéo kín / khi không có người thì mở (tuỳ chọn).
  - **Nắng chiếu thật:** ánh sáng mặt trời đi qua kính phòng họp tạo vệt sáng trên bàn/sàn/tường, vệt di chuyển theo giờ trong ngày; khi rèm kéo thì vệt sáng yếu đi/khuếch tán mềm, khi mở rèm thì sáng gắt hơn, có bóng đổ của khung kính và người/ghế.
  - Hạt bụi/god-ray nhẹ (chỉ ở mức Trung bình/Cao); mức Thấp dùng vệt sáng bake sẵn rẻ tiền.
  - Ban đêm: rèm mở thấy đèn thành phố/sông bên ngoài, rèm kéo thì phòng ấm, đèn phòng họp bật.
  - Áp dụng cùng nguyên lý cho rèm/nắng ở phòng giám đốc, khu agent (mép kính phía sông) và pantry; có thể kéo rèm riêng từng ô kính.
  - Đạt: ảnh `final-meeting-curtain-open.png`, `final-meeting-curtain-closed.png`, `final-meeting-sunbeam.png`; kiểm cùng góc, rèm mở/đóng, buổi sáng/trưa/chiều.
- [ ] **C16c. Nắng & ánh sáng ngày–đêm toàn văn phòng:** hướng mặt trời đúng vị trí thật (Q1 TP.HCM, nhìn ra sông Sài Gòn), vệt nắng qua cửa kính trên sàn gỗ ở khu agent/lối vào/phòng giám đốc, đổi theo giờ; bóng đổ mềm; nắng gắt buổi trưa, vàng ấm buổi chiều, ban đêm ánh đèn nội thất; chuyển ngày/đêm không giật. Mức Thấp dùng ánh sáng bake/ít đèn nhưng vẫn thấy vệt nắng.
- [ ] **C16e. Rèm ở mặt kính ngoài (view sông/thành phố) — toàn bộ vách kính bao quanh văn phòng (người dùng bổ sung):**
  - Mỗi ô/nhịp kính mặt ngoài (khu agent, lối vào, pantry, lounge, phòng giám đốc, ban công) có rèm riêng: roller blind lọc nắng hoặc rèm voan + rèm dày hai lớp (chọn theo khu), có hộp rèm/ray trên trần, thanh dưới, dây/xích kéo.
  - **Kéo từng ô hoặc cả dãy:** tương tác `E` ở gần ô kính ("Kéo rèm ô này" / "Kéo cả dãy"), có công tắc trung tâm ("Mở tất cả rèm" / "Đóng tất cả" / "Tự động theo nắng"); rèm cuộn lên/xuống hoặc dồn nếp mượt, kéo nửa chừng được, nhớ trạng thái (lưu SQLite).
  - **Chế độ tự động theo nắng:** buổi sáng/chiều nắng chiếu thẳng vào thì rèm ô đó hạ xuống một phần; khi trời tối hoặc có tập trung xem cảnh thì mở; ghi rõ người dùng bật/tắt được.
  - **Nhìn từ trong ra:** rèm mở thấy rõ sông Sài Gòn, cầu Ba Son, Thủ Thiêm; rèm hạ một phần vẫn lờ mờ thấy thành phố qua lớp voan (độ trong suốt đúng, không làm mất ánh sáng quá); rèm đóng kín thì phòng mát/tối, nắng chỉ lọt qua mép.
  - **Nhìn từ ngoài vào** (camera ngoại cảnh/view cầu Ba Son nếu có): mặt kính thấy rèm ở các mức mở khác nhau, tạo cảm giác tòa nhà có người dùng, không đồng đều giả tạo.
  - Ánh sáng: nắng xuyên rèm khuếch tán mềm trên sàn gỗ; khe hở mép rèm hắt vệt sáng; bóng của thanh rèm; ban đêm đèn nội thất hắt ra ngoài qua voan.
  - Rèm không che nhãn/gợi ý tương tác, không xuyên qua ghế/bàn/cây gần kính; camera đi sát kính không xuyên rèm.
  - Hiệu năng: dùng chung vật liệu + `InstancedMesh`/gộp mesh cho rèm lặp; ở mức Thấp dùng rèm đơn giản (mặt phẳng + texture), tắt mô phỏng nếp động; không làm tụt FPS (xem G7).
  - Đạt: ảnh `final-curtain-facade-open.png`, `final-curtain-facade-half.png`, `final-curtain-facade-closed.png`, `final-curtain-night.png`, `final-curtain-from-outside.png`; kiểm ở khu agent và phòng giám đốc; thử "Tự động theo nắng" ở sáng/trưa/chiều.
- [ ] **C16d. Cửa kính & rèm tương tác chung:** cửa mở/đóng, rèm kéo, đèn bật/tắt (công tắc) là tương tác `E` thống nhất, có gợi ý đúng ngữ cảnh, nhân vật có cử chỉ tay tương ứng (B17).
- [ ] **C17. Pantry:** tủ bếp trên/dưới, mặt đá, bồn rửa + vòi, máy pha cà phê + cối xay + ly xếp, máy nước nóng/lạnh, tủ lạnh, lò vi sóng, giỏ trái cây, kệ ly/đĩa, thùng rác phân loại, bảng menu/nội quy, bàn bar + ghế cao, đèn thả.
  - C4 đã làm lại tủ dưới, bồn và vòi, máy espresso với cối xay, kệ ly/đĩa, tủ lạnh, bảng đồ uống và bàn bar. Còn tủ trên, máy nước nóng/lạnh, lò vi sóng và lượt kiểm tổng thể C17.
- [ ] **C18. Góc thư giãn & game:** sofa chữ L/ghế lười, thảm, bàn trà có sách/tạp chí/ly, TV lớn + kệ TV, console + tay cầm + loa, kệ đĩa/sách, bean bag, đèn sàn, đèn neon/LED nhấn, poster, cây lớn; góc game có bàn + ghế gaming + màn hình + tai nghe + bàn phím cơ + thảm chuột.
  - Yêu cầu TV giải trí (người dùng cập nhật): **phát video có tiếng**. Cho chọn tệp video `.mp4`/`.webm` trên ổ `E:` để phát trên mặt TV 3D hoặc dán liên kết YouTube (video hoặc livestream). Có nút tạm dừng, chỉnh âm lượng và tắt tiếng khi cần. Chỉ nạp khi bật TV và tự tạm dừng khi ẩn cửa sổ hoặc dùng đồ họa mức Thấp.
  - Trau chuốt khung TV, bố cục trình phát và khu vực điều khiển cùng ngôn ngữ thiết kế với điện thoại và máy tính. Kiểm nút TV, thao tác trực tiếp trên TV 3D và ảnh ở kích thước cửa sổ tối thiểu.
  - Nút X thu gọn TV và giữ phiên phát. Tệp video đang phát hiện trên mặt TV 3D. Khung YouTube bám bốn góc mặt TV khi xoay và zoom camera. Video chỉ chuyển xuống trình phát góc phải khi TV ra khỏi tầm nhìn hoặc màn hình quá nhỏ. Nút dừng hoặc “Tắt TV” dừng cả hình lẫn tiếng và đưa mặt TV về trạng thái tắt.
  - Cách kiểm TV: phát một tệp có âm thanh và một liên kết YouTube phát được, kiểm cả hình lẫn tiếng và các nút điều khiển.
  - Đã kiểm tệp WebM có cảnh động và âm thanh trên ổ E, giải mã cả hình lẫn tiếng ở âm lượng 32%, đổi tắt/bật tiếng và chiếu lên TV 3D. Chi tiết trong `renders/verify-device-media.json`. Kiểm hành vi mới của nút X với MP4 và livestream YouTube có tiếng, mở trình phát thu gọn, tạm dừng/phát tiếp và tắt hẳn. Đã xem `renders/final-media-dock-tv-playing.png`, `renders/final-media-dock-tv-off.png`, `renders/final-media-dock-youtube-room.png`. Kết quả trong `renders/verify-media-dock.json` và `renders/verify-media-dock-youtube.json`.
  - Đã kiểm thêm hai đường dẫn MP4 mô phỏng qua HTTPS. Video có quyền CORS hiện trên TV 3D, video bị giới hạn vẫn phát hình và tiếng trong trình phát góc phải. Đã xem `renders/final-media-dock-remote-projects.png`, `renders/final-media-dock-remote-corner.png`. Chi tiết trong `renders/verify-media-dock-remote.json`.
  - Đã kéo chuột xoay, cuộn zoom và đi trước TV ở cửa sổ Windows 1100×680, DPI 125%. YouTube nằm sau lớp hình 3D, bị thân nhân vật che đúng chiều sâu, bám mặt TV khi xoay/zoom và giữ nút riêng của YouTube. Đổi sang góc cửa vào thì cùng phiên tiếp tục trong viên thuốc. Đã xem `renders/final-tv-screen-depth.jpg`; kết quả `cameraMovement` và `depth` trong `renders/verify-media-dock-youtube.json`.
  - Đã xem khung điều khiển TV ở trạng thái phát và tắt trong `renders/final-media-dock-tv-dialog-controls.png` và `renders/final-media-dock-tv-dialog-standby.png`. Nút “Tắt TV” dừng và bỏ nguồn trong khung lớn.
  - Kiểm bổ sung trên Tauri/WebView2 ở 1100×680 và DPI 125%. MP4 H.264/AAC phát hình và tiếng ở âm lượng 50%. TV dừng khi thu nhỏ bằng nút trong ứng dụng hoặc khi Windows trực tiếp thu nhỏ cửa sổ. Đổi đồ họa sang Thấp cũng dừng phát và đưa mặt TV về trạng thái chờ. Livestream YouTube France 24 phát hình và giải mã âm thanh trong cửa sổ TV. Đã mở xem `renders/final-c18-room-on.png`, `renders/final-c18-room-off.png`, `renders/final-c18-low-paused.png`, `renders/final-c18-youtube-live.png`. Kết quả trong `renders/verify-c18-playback.json`. C18 còn các hạng mục nội thất.
- [ ] **C19. Quầy lễ tân/sảnh vào:** quầy hoặc kệ chào, logo CrewDeck phát sáng, kệ giày/mắc áo, thảm chùi chân, cây cảnh, ghế chờ, bảng chỉ dẫn; cửa kính có tay nắm, bản lề.
- [ ] **C20. Tường & trần:** tường có tranh/typography/kệ trưng bày/bảng ghim, mảng gỗ lam, cột có ốp; trần có hệ đèn panel/dải LED, thanh ray, miệng gió, đầu phun sprinkler, tấm tiêu âm; biển EXIT, đồng hồ treo tường, camera an ninh nhỏ.
- [ ] **C21. Cây xanh & trang trí:** nhiều loại cây (cây lớn trong chậu, cây treo, cây để bàn), chậu đa dạng; tranh, tượng nhỏ, đồng hồ, bình hoa; không đặt cây dạng "cầu xanh trơ".
- [ ] **C22. Phòng giám đốc – nâng cấp:** bàn gỗ óc chó đúng tỉ lệ + laptop + màn hình + bút + đồng hồ để bàn + cúp/biển tên + đèn bàn, ghế da cao cấp, tủ sách đầy sách (nhiều màu gáy), bộ sofa tiếp khách + bàn trà + ấm trà/ly, thảm họa tiết, tranh lớn, cây, đèn sàn, tủ rượu/bar mini, bảng tên động, tường kính nhìn xuống khu agent + ban công nhìn sông; có cảm giác sang nhưng gọn.
  - Đã bỏ tranh hình tròn giữ chỗ; mục tranh trang trí hoàn chỉnh vẫn để mở.
  - Phối cảnh cần ra chất tầng lửng văn phòng cao tầng. Dùng lan can, khung kính, trần và tỷ lệ nội thất đồng bộ; kiểm ảnh từ cửa phòng, từ bàn nhìn xuống và từ tầng dưới nhìn lên.
- [ ] **C23. Chi tiết nhỏ có động:** màn hình hiển thị nội dung khác nhau (code/biểu đồ/terminal), TV chiếu phim, đèn LED đổi màu theo trạng thái agent, đèn bàn bật/tắt theo trạng thái, hơi nước từ ly cà phê, bảng LED cập nhật, rèm/lá cây rung nhẹ, đèn thang máy chỉ tầng.
- [ ] **C24. Chất lượng vật liệu/ánh sáng khu nội thất:** gỗ có vân + roughness hợp lý, kim loại có phản chiếu nhẹ, kính có phản xạ, vải có normal/độ nhám; bóng tiếp xúc (contact shadow/AO giả) dưới bàn ghế để đồ không "nổi"; ánh sáng ấm cho pantry/lounge, trung tính cho khu làm việc; đèn nhấn tạo chiều sâu.
- [ ] **C25. Bố cục & lối đi:** đo khoảng cách lối đi ≥ 1.2 m, không đồ chắn đường đi của nhân vật; bàn xếp theo cụm có hướng khác nhau; khu chức năng tách bằng vách/kệ/thảm; có "điểm nhìn" đẹp từ cửa vào (trục nhìn thẳng tới bảng LED hoặc cửa sổ sông).
- [ ] **C26. Rà soát lỗi hình học:** không z-fighting, không đồ xuyên nhau, không đồ lơ lửng, không khe hở giữa sàn/tường/kính, không chữ bị ngược/mờ (đọc được bảng LED, bảng tên, menu, bảng trắng).
- [ ] **C27. Ngân sách hiệu năng cho tiểu tiết:** dùng `InstancedMesh` cho vật lặp (ghế, sách, cây, đèn), gộp geometry tĩnh, tái dùng vật liệu, tắt chi tiết nhỏ ở mức Thấp (xem G7) nhưng giữ bố cục; đo draw call/triangles trước-sau trong `docs/PERFORMANCE.md`.
- [ ] **C28. Khu hút thuốc:** có khu ngoài trời tách khỏi phòng họp, pantry và lounge, lối đi rõ, biển chỉ dẫn và gạt tàn. Chụp ảnh từ lối vào khu và góc nhìn ra sông. Kiểm cửa, lan can và lối đi trong app.

## D. Ngoại cảnh TP.HCM
Tham khảo người dùng đưa (chỉ để đối chiếu bố cục/silhouette; kiểm tra giấy phép trước khi dùng asset ngoài): https://ankapong.com/quy-hoach/ho-chi-minh-3d/ · https://sketchfab.com/saigon3dcity · https://sketchfab.com/3d-models/ho-chi-minh-city-vietnam-city-and-urban-9440e92e33ac4dbf9e9f430dbbc6f2f9
- [ ] **D0. Nghiên cứu hướng nhìn thật:** từ Saigon Marina IFC (Ba Son, Q1) nhìn ra: sông Sài Gòn, cầu Ba Son, bán đảo Thủ Thiêm (Empire City, Metropole Thủ Thiêm, công viên ven sông), Landmark 81 phía xa, Bitexco phía trung tâm. Ghi hướng la bàn + khoảng cách vào `docs/` để dựng đúng.
- [ ] **D1. Saigon Marina IFC + bến du thuyền Grand Marina** (toà nhà bên cạnh, bến tàu, du thuyền).
- [ ] **D2. Cầu Ba Son** dây văng: đối chiếu hình dáng trụ tháp nghiêng về Thủ Thiêm và hai mặt phẳng dây, mặt cầu có làn xe và xe chạy. Ban đêm chiếu sáng dây văng theo các đoạn dọc cầu, các đoạn kế tiếp đổi màu trong bảng bảy màu và nhìn thấy nhiều vùng màu cùng lúc.
  - Đối chiếu ảnh và thông số ở [Cổng thông tin du lịch TP.HCM](https://hello.hochiminhcity.gov.vn/vi/discover/cau-ba-son) và [hồ sơ chiếu sáng của Signify](https://www.assets.signify.com/is/content/Signify/Assets/signify/vietnam/20250528-signify-case-study-ba-son.pdf).
- [ ] **D3. Thủ Thiêm:** công viên ven sông, cánh đồng hướng dương, đường dạo, Empire City, The Metropole.
- [ ] **D4. Bitexco** (kèm sân đỗ trực thăng) và **Landmark 81** đúng hình dáng/vị trí.
- [ ] **D5. Sông:** nước có sóng + phản chiếu bầu trời/toà nhà, tàu thuyền/phà/du thuyền di chuyển.
- [ ] **D6. Bầu trời:** gradient, mặt trời, mây; chuyển ngày/đêm mượt; ban đêm đèn thành phố, đèn cầu, sao.
- [ ] **D7. Toà nhà** đa dạng (cao thấp, vật liệu, mái, đèn), không phải hộp xám giống nhau; cây có thân + tán thật, không phải cầu xanh; đường bờ sông, giao thông.
- [ ] **D8. Kiểm tra 6 góc:** cửa vào, khu agent, phòng giám đốc, nhìn xuống khu agent từ giám đốc, ban công/sông, ban đêm (ảnh `final-*.png`).
- [ ] **D9. Hiệu năng ngoại cảnh:** không làm tụt FPS dưới ngưỡng ở mục G (dùng LOD/instancing, ẩn khi không nhìn thấy).

## E. Điều khiển & camera (người dùng báo "khó khó")
- [ ] **E1. Click sàn để đi:** vòng đánh dấu đích, đi theo đường tránh vật cản, click lại đổi đích.
- [ ] **E2. WASD/mũi tên** theo hướng camera, `Shift` chạy (nếu có), gia tốc mượt, không trượt khi dừng.
- [ ] **E3. `E` tương tác đúng ngữ cảnh:** xem tiến độ agent, mở cửa, ngồi ghế, dùng máy pha cà phê, đọc bảng LED; gợi ý hiện/ẩn đúng khoảng cách; bấm chuột vào gợi ý cũng chạy.
  - Kiểm rời sofa ở cả hai tầng bằng `E`, WASD và bấm sàn. Bước đầu phải bắt đầu ở vị trí đi được ngoài collider. Bằng chứng bộ điều khiển: `renders/verify-seat-exit.json`. Còn kiểm thao tác trong cửa sổ app.
- [ ] **E4. Camera ổn định** qua cửa, cầu thang, lối hẹp; không xuyên tường, không giật khi đổi tầng, không lật.
- [ ] **E5. Xoay/zoom camera** bằng kéo chuột/cuộn, giới hạn góc hợp lý; nút camera đáy chuyển khu mượt.
- [ ] **E6. Điều khiển có hướng dẫn nhìn thấy được** lần đầu (gợi ý ngắn, tự ẩn), không rườm rà.
- [ ] **E7. Thử thực tế:** người dùng đi từ cửa vào → bảng LED → pantry → lên phòng giám đốc → ngồi ghế, không phải mò.

## F. 11 mục nghiệm thu gốc
- [ ] **F1.** Ảnh render từ cửa vào và từ tầng giám đốc nhìn xuống: cụm bàn, lối đi, phòng họp, pantry, góc thư giãn thành văn phòng mở.
- [ ] **F2.** Kiểm tra toàn bộ giao diện: thiết lập lần đầu → bảng theo dõi → diff → Cài đặt.
- [ ] **F3.** Đặt tên giám đốc; tên trên nhân vật + bảng phòng; đổi trong Cài đặt; **đóng và mở lại app** vẫn giữ.
- [ ] **F4.** Giám đốc đi lại, tương tác nội thất, xem tiến độ agent, mở bảng LED.
- [ ] **F5.** Quan sát agent: đi làm, pha cà phê, ngủ gục, xem phim, chơi game; phát tín hiệu mới → về hoạt ảnh làm việc.
- [ ] **F6.** Từ cấu hình trống: kết nối 1 agent khi chưa có repo → thêm 2 repo local (`D:\khang-qlcsvc` chỉ đọc + `sandbox-repo`) → chuyển / tạm dừng / đổi mục tiêu.
- [ ] **F7.** Tổng quan và từng mục tiêu lọc đúng theo repo/agent/phiên, kể cả agent chưa gắn repo.
- [ ] **F8.** Hoạt động thật với từng tích hợp công bố hỗ trợ (Codex, Antigravity, Claude Code): tên agent, model nếu có, thời điểm, thông báo khi mất tín hiệu.
- [ ] **F9.** Sửa 1 tệp thử trong `sandbox-repo` → hiện trên bảng LED → mở đúng diff; trường hợp Git thấy thay đổi chưa xác định agent.
- [ ] **F10.** So sánh độ mượt trước/sau: di chuyển, nhiều agent, dữ liệu cập nhật, mở diff.
- [ ] **F11.** Cài bộ cài Windows trong môi trường sạch; mở lại: tên, mục tiêu, kết nối, lịch sử còn nguyên.

## G. Hiệu năng & tài nguyên (CPU / RAM / GPU) — chạy nhẹ trên máy yếu
**Nguyên tắc: máy của người dùng có thể yếu hơn máy dev rất nhiều.** Máy dev (Intel Core 5 210H, 20 GB RAM, Intel Graphics + RTX 3050 Laptop) chỉ dùng để đo, KHÔNG phải cấu hình mục tiêu. Càng nhẹ càng tốt.

**Cấu hình mục tiêu tối thiểu (người dùng đã đồng ý với đề xuất ở lượt 2026-12-10):** CPU 4 nhân (i3 đời cũ/Ryzen 3), RAM 8 GB, chỉ GPU tích hợp (Intel UHD / AMD Vega), màn hình 1366×768 đến 1080p, không cần card rời. Ứng dụng phải dùng được mượt trên mức này.

- [ ] **G0. Giả lập máy yếu để đo:** hạ tải bằng cách ép chạy GPU tích hợp (Windows Graphics Settings → Power saving), giới hạn CPU (CDP `Emulation.setCPUThrottlingRate` 4× và 6×), cửa sổ 1366×768, thử luôn pixel ratio 1. Ghi từng mức vào `docs/PERFORMANCE.md`. Nếu có máy yếu thật thì đo thêm.
- [ ] **G0b. Tự nhận diện cấu hình và chọn chất lượng:** lúc khởi động đọc `navigator.hardwareConcurrency`, `deviceMemory`, loại GPU (WebGL renderer string), tốc độ khung hình thử 2–3 giây → tự chọn "Tối ưu FPS / Cân bằng / Cao". Người dùng đổi tay được trong Cài đặt.
- [ ] **G0c. Chế độ nhẹ (Lite):** tắt bóng đổ động, tắt `RectAreaLight`, bỏ phản chiếu nước (dùng màu/texture tĩnh), pixel ratio 1, nhân vật xa dùng mô hình/hoạt ảnh đơn giản, giảm mật độ toà nhà/cây ngoại cảnh, khung hình giới hạn 30 FPS. Vẫn nhìn đẹp, đủ nhận ra bối cảnh.
- [ ] **G0d. Ngân sách tài nguyên (đề xuất, người dùng chốt):** nhàn rỗi < 2% CPU, < 400 MB RAM toàn bộ tiến trình app; đang đi bộ ≥ 30 FPS ổn định (1% low ≥ 24) ở chế độ Lite trên GPU tích hợp với CPU throttle 4×; khởi động đến thấy cảnh < 5 giây; dung lượng bộ cài càng nhỏ càng tốt (mục tiêu < 150 MB, đo thực tế).
  - **Trần RAM toàn app 1 GB (1.000 MB).** Đo tổng bộ nhớ các tiến trình CrewDeck từ lúc mở đến lúc đi bộ, đổi tầng, theo dõi nhiều agent, cập nhật Git và mở diff. Ghi mức đỉnh, cấu hình đồ họa và phạm vi tiến trình tính vào số đo.
- [ ] **G0e. Giảm tải nền:** quét Git/nhật ký theo sự kiện + khoảng nghỉ dài khi không có thay đổi (không poll dày), dừng đọc khi cửa sổ ẩn, giới hạn kích thước diff/log nạp vào bộ nhớ, SQLite cắt bớt lịch sử.
  - Kết quả hiện tại: bản dev dùng sự kiện Windows cho repo và thư mục log đã cấu hình, phát tín hiệu về giao diện qua SSE và gộp cập nhật dồn dập. Kiểm tra dự phòng khoảng 12 giây khi có SSE, 3,5–4,5 giây khi mất SSE. Kiểm cuối sau khi cảnh đã tải xong ghi 461 ms khi lưu, 598 ms khi phục hồi nội dung về HEAD, 662 ms khi log Codex có thao tác đọc, 653 ms khi xóa. Chưa đo CPU/RAM của bản desktop sau sửa.
  - Bằng chứng: `renders/verify-realtime.json`.
- [ ] **G0f. Giảm bộ nhớ GPU/RAM:** nén texture (KTX2/giảm kích thước), nén mô hình (Draco/meshopt), dùng chung một bộ xương/clip cho mọi nhân vật, giải phóng tài nguyên khi đổi tầng/khu, giới hạn kích thước texture theo chất lượng.
- [ ] **G0g. Giảm tiến trình desktop:** giữ một cửa sổ Tauri/WebView2, giảm tải khi ẩn, đo số tiến trình core, browser, renderer, GPU và tiến trình nền. So sánh cùng cảnh trước và sau khi bỏ backend Node chuyển tiếp.
Chuẩn trước tối ưu (`docs/perf-before.json`, Intel Graphics 1440×900): đi bộ 68.4 FPS / 1% low 28.8 / max 48.5 ms · xoay camera 91.2 FPS · chuyển tầng hitch max 270.8 ms · nhiều agent 143.5 FPS.
- [ ] **G1. Đo sau** bằng `scripts/perf-bench.mjs` → `docs/perf-after.json`, cùng máy, cùng kịch bản. Mục tiêu: 1% low ≥ 45 FPS khi đi bộ; hitch chuyển tầng < 100 ms.
- [ ] **G2. Tiết kiệm điện:** nhàn rỗi ~20 FPS; cửa sổ ẩn/thu nhỏ → dừng render (GPU ~0%); khôi phục tức thì khi quay lại.
- [ ] **G3. Tối ưu theo điểm nghẽn đo được:** tái dùng geometry/vật liệu, instancing (cây, cửa sổ toà nhà), giảm số đèn/bóng đổ, cắt vật thể ngoài tầm nhìn, tải theo khu vực, nén texture. Ghi từng thay đổi + số đo trước/sau.
- [ ] **G4. Tài nguyên tiến trình:** RAM và CPU% của Tauri core, WebView2 (browser, renderer, GPU) và backend chạy cùng app, sau 5 phút nhàn rỗi và khi đi bộ. Đo GPU% từ Task Manager/`typeperf`. Đối chiếu ngân sách ở G0d.
- [ ] **G5. Rò rỉ:** chạy 30 phút, đổi tầng/ngày-đêm lặp lại, JS heap và số geometry/texture trong `renderer.info` không tăng liên tục.
- [ ] **G6. Đọc Git/nhật ký ở nền** (không chặn luồng render); mở diff lúc dữ liệu đang cập nhật không làm tụt FPS; hiện trạng thái chờ ngay khi bấm.
- [ ] **G7. Tuỳ chỉnh đồ họa trong Cài đặt: Tự động / Thấp (Lite) / Trung bình / Cao.** Mặc định Tự động (theo G0b). Mỗi mức phải khác nhau thật và đo được:
  - **Thấp (Lite):** theo G0c (không bóng động, không RectAreaLight, nước tĩnh, pixel ratio 1, 30 FPS, ngoại cảnh giản lược, texture nhỏ).
  - **Trung bình:** bóng đổ độ phân giải vừa chỉ cho khu gần, ánh sáng cơ bản + vài đèn nhấn, nước có sóng nhưng không phản chiếu thật, pixel ratio ≤ 1.25, 45–60 FPS, ngoại cảnh đủ nhận ra Ba Son/Thủ Thiêm/Bitexco/Landmark 81.
  - **Cao:** bóng đổ chất lượng, `RectAreaLight`, phản chiếu nước/kính, pixel ratio ≤ 2, antialias, ngoại cảnh đầy đủ chi tiết, 60 FPS.
  - Đổi mức áp dụng ngay không cần khởi động lại, được lưu vào SQLite và khôi phục khi mở lại.
  - Có tuỳ chọn riêng (nâng cao, tuỳ chọn): giới hạn FPS, bóng đổ bật/tắt, phản chiếu bật/tắt, độ phân giải render (%).
  - Tự hạ mức khi FPS thấp kéo dài (có báo cho người dùng, tắt được).
  - Đạt: bảng đo FPS + RAM + GPU% cho từng mức trong `docs/PERFORMANCE.md`; ảnh chụp cùng một góc ở 3 mức (`final-quality-low.png`, `final-quality-medium.png`, `final-quality-high.png`) để thấy khác biệt, mức Thấp vẫn nhìn đẹp.
- [ ] **G8. `docs/PERFORMANCE.md`:** ghi rõ máy dùng để đo (Intel Core 5 210H, 20 GB, Intel Graphics + RTX 3050 Laptop, Win11) và nói rõ đây không phải cấu hình yêu cầu; bảng trước/sau theo từng mức giả lập máy yếu (G0); cấu hình tối thiểu khuyến nghị; chỗ còn giật.

## H. Đóng gói & phân phối
- [ ] **H1. Tauri + Rust** (`src-tauri/`): chạy giao diện Three.js trong một cửa sổ WebView2 và một bản app duy nhất. Hộp thoại chọn thư mục của hệ điều hành, quyền IPC theo đúng cửa sổ và chỉ cấp lệnh cần dùng. Bản thử có thể dùng Node dev server chỉ bind `127.0.0.1`. Nghiệm thu bản phân phối sau khi Git, connector log và SQLite chạy bằng Rust.
- [ ] **H2. Dữ liệu người dùng** lưu ở thư mục dữ liệu của app (SQLite): tên giám đốc, cấu hình, mục tiêu, lịch sử; `CREWDECK_DATA_DIR` ghi đè được.
- [ ] **H3. Bộ cài Windows (NSIS `.exe`)** build vào `E:\antigravity-monitor\release\`; có icon, tên, phiên bản, gỡ cài được.
- [ ] **H4. Cài thử sạch** vào `E:\antigravity-monitor\test-install\CrewDeck` với profile `…\clean-profile`: mở app → onboarding → đặt tên + mục tiêu → tắt → mở lại → dữ liệu còn. Đo RAM/CPU của bản đã cài.
- [ ] **H5. Microsoft Store:** cấu hình `appx`/MSIX (identity, publisher, logo các cỡ, capabilities tối thiểu), hướng dẫn ký + nộp; kiểm bằng công cụ có sẵn nếu chạy được (ghi rõ nếu chưa chạy được).
- [ ] **H6. macOS:** `dmg`/`zip` universal (x64 + arm64), `entitlements.mac.plist`, workflow `.github/workflows/release.yml` trên runner macOS, đường dẫn log agent trên macOS (`~/.codex`, `~/.claude`, …) xử lý đúng khác Windows, ghi chú ký + notarize. Ghi rõ nếu chưa thể build thử trên máy này.
- [ ] **H7. Kết nối từng agent** (cách lấy dữ liệu, cấu hình cần, sự kiện theo dõi được, "Kiểm tra kết nối", hướng xử lý lỗi) trình bày trong app + `docs/AGENT_CAPABILITIES.md`; không yêu cầu API key trừ khi bắt buộc.
  - Trong luồng thiết lập, mỗi nguồn cần chỉ rõ cách kết nối, thư mục hoặc cơ chế cung cấp dữ liệu, cách kiểm tra và cách khôi phục khi mất tín hiệu. Trong bảng theo dõi, hiển thị model và phiên thật, phân biệt đọc/sửa tệp, cho mở diff từ sự kiện có thay đổi Git, và giữ trạng thái chưa xác định khi nguồn không đủ dữ liệu. Avatar theo model độc lập với hỗ trợ connector.
  - Kết quả: đã kiểm đường dẫn tệp nguồn cho Codex, Antigravity, Claude Code và chế độ chỉ có tệp trạng thái của Claude Code. Bảng Agent mở chi tiết để thấy mã phiên, file đã đọc và thư mục dò log. Kiểm tra kết nối một phiên đọc đúng phiên đã ghim, kể cả khi có 16 phiên mới hơn, và báo lỗi nếu không tìm thấy phiên. Làm mới tự động giữ mục chi tiết, focus và kết quả kiểm tra. Đã kiểm mất kết nối và tự phục hồi trong profile tách riêng.
  - Bằng chứng: `renders/verify-monitoring.json`, `renders/verify-agent-panel.json`, `renders/final-agent-source-verified.png`, `renders/final-agent-source-offline.png`.
- [ ] **H8. Tài liệu:** `docs/USER_GUIDE.md` (cài, thiết lập lần đầu, kết nối agent, điều khiển), `docs/AGENT_CAPABILITIES.md`, `docs/PERFORMANCE.md`, `docs/DISTRIBUTION.md`.
- [ ] **H9. Bảo mật cơ bản:** chỉ đọc cục bộ; chặn đọc `.env`/khoá/bí mật trong diff; kiểm tra Host/Origin; không gửi dữ liệu ra ngoài.

## I. Bàn giao cuối
- [ ] Link localhost `http://localhost:5186` chạy được.
- [ ] Ảnh/video thao tác (bộ `final-*.png`).
- [ ] Kết quả đo hiệu năng (`docs/perf-after.json`, `docs/PERFORMANCE.md`).
- [ ] Bộ cài Windows trong `release/`.
- [ ] Hướng dẫn sử dụng + bảng tính năng theo agent.
- [ ] Báo cáo trung thực: liệt kê mục chưa đạt / chưa làm.

---
## Thứ tự làm đề xuất
1. B (nhân vật) → nhìn ảnh cận từng hoạt động.
2. A (vỏ app, nhãn nổi, onboarding, dock).
3. C (nội thất, phòng giám đốc) rồi D (ngoại cảnh, có D0 nghiên cứu).
4. E (điều khiển) thử đi một vòng thật.
5. G (đo hiệu năng) → H (Tauri + Rust, bộ cài, Store, macOS) → F (nghiệm thu) → tick.
