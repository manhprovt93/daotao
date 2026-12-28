# Đưa hệ thống Đào tạo Online lên https://daotao.manhnt-vh.workers.dev

## Mô hình
Trình duyệt → Cloudflare Worker (giao diện, API, video) → Apps Script → Google Sheet + Email

Dữ liệu vẫn nằm trong Google Sheet của bạn.

## Bước 1. Chuẩn bị
- Tài khoản Google đang giữ file Sheet, tài khoản Cloudflare (miễn phí).
- Cài Node.js bản LTS mới (từ 22.19 trở lên) tại https://nodejs.org
- Giải nén `daotao.zip`, ví dụ vào `C:\daotao`.
- Tạo một mã bí mật (API_TOKEN). Chạy lệnh sau rồi lưu kết quả lại:

      node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

## Bước 2. Apps Script
1. Mở Google Sheet → **Tiện ích mở rộng → Apps Script**.
2. Sao lưu code cũ. Thay toàn bộ `Code.gs` bằng file `apps-script/Code.gs`, bấm Lưu.
3. **Cài đặt dự án (bánh răng)**:
   - Múi giờ: `(GMT+07:00) Ho Chi Minh`. Sai múi giờ thì giờ vào học bị lệch.
   - **Thuộc tính tập lệnh** → thêm `API_TOKEN` = mã ở Bước 1.
4. **Triển khai → Tùy chọn triển khai mới → Ứng dụng web**:
   - Thực thi với tư cách: **Tôi**
   - Người có quyền truy cập: **Bất kỳ ai** (vẫn được bảo vệ bằng API_TOKEN)
5. Cấp quyền khi được hỏi, rồi sao chép URL kết thúc bằng `/exec`.
6. Mở thử URL đó, thấy dòng "API đào tạo đang chạy" là đúng.

Nếu web app cũ (bản `doGet` trả giao diện) còn chạy: **Quản lý triển khai → Lưu trữ** bản đó,
vì bản cũ gửi cả đáp án về trình duyệt.

Mỗi lần sửa Code.gs: **Quản lý triển khai → Chỉnh sửa → Phiên bản mới**. URL giữ nguyên.

## Bước 3. Video trên Drive
- Mỗi video đặt **Chia sẻ → Bất kỳ ai có đường liên kết → Người xem**, và cho phép tải xuống.
- Dùng file MP4 (H.264 + AAC).

## Bước 4. Đẩy lên Cloudflare
Mở Terminal (Windows: PowerShell) tại thư mục dự án:

    npm install
    npx wrangler login
    npx wrangler deploy
    npx wrangler secret put GAS_URL
    npx wrangler secret put API_TOKEN

- `login`: trình duyệt mở ra, bấm **Allow**. Đăng nhập đúng tài khoản có subdomain `manhnt-vh`.
- `GAS_URL`: dán URL `/exec`. `API_TOKEN`: dán đúng mã ở Bước 1.
- Nếu PowerShell chặn `npm`/`npx`, gõ `npm.cmd` / `npx.cmd`.
- Subdomain tài khoản phải là `manhnt-vh` (Cloudflare → Workers & Pages). Tên `daotao` đặt trong `wrangler.jsonc`.
- Nếu tài khoản đã có Worker tên `daotao`, lệnh deploy sẽ ghi đè Worker đó.

## Bước 5. Kiểm tra
Trong sheet **Online**, thêm một buổi học thử bắt đầu sau 2–3 phút. Thêm chính bạn vào **Training**
(đúng ngày) và **Nhân sự**, thêm câu hỏi vào **Câu hỏi**. Sau đó:
1. Mở https://daotao.manhnt-vh.workers.dev
2. Chọn Trung tâm và nhân viên, chờ tới giờ, bấm vào khóa học.
3. Xem hết video, làm bài, nộp.
4. Kiểm tra sheet **Kết quả** và email.

Thử trên cả điện thoại (Android và iPhone).

## Lỗi thường gặp
| Hiện tượng | Cách xử lý |
|---|---|
| "Lỗi kiểm tra lịch" | Chạy `npx wrangler tail` để xem log; kiểm tra GAS_URL, quyền "Bất kỳ ai" |
| "Không có quyền truy cập" | API_TOKEN ở hai nơi không trùng nhau |
| "Không kết nối được Apps Script" | GAS_URL sai (phải là `/exec`, không phải `/dev`) |
| Video không phát | Kiểm tra chia sẻ Drive; file có thể đã hết hạn mức tải |
| Giờ bị lệch | Chỉnh múi giờ dự án Apps Script rồi triển khai phiên bản mới |
| Sửa giao diện không đổi | Chạy lại `npx wrangler deploy`, tải lại trang |

## Giới hạn cần biết
- Chưa có đăng nhập: ai có link đều chọn được tên người khác.
- Apps Script giới hạn số lượt chạy đồng thời và số email mỗi ngày. Lớp đông nên thử trước.
- Nếu nhiều người xem cùng lúc, Google Drive có thể chặn tải. Khi đó nên chuyển video sang
  Cloudflare R2 hoặc Stream.
