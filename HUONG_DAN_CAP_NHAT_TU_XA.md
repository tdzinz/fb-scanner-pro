# Hướng dẫn Cập nhật Từ xa cho mọi máy đang dùng App (giống Zalo)

App **FB Scanner Pro v2.0+** hỗ trợ **cập nhật nóng file `app.asar` (~5MB)** qua **GitHub Releases** hoàn toàn miễn phí — tải chỉ mất ~3 giây, tự khởi động lại và **giữ nguyên 100% phiên đăng nhập Facebook** của người dùng.

---

## 1. Thiết lập 1 lần duy nhất (2 phút)
1. Tạo 1 repository **Public** trên GitHub (ví dụ: `ten-ban/fb-scanner-updates`).
2. Mở file **`E:\Tools\fb-group-app\update-config.json`** và điền tên repo của bạn:
   ```json
   {
     "githubRepo": "ten-ban/fb-scanner-updates",
     "autoCheckOnStartup": true
   }
   ```
   *(Hoặc bấm nút **`🔄 Cập nhật`** ngay trên thanh tiêu đề trong app để nhập trực tiếp.)*
3. Đóng gói lại app 1 lần để gửi thư mục `FB Group Scanner Pro-win32-x64` (nén `.zip`) cho người khác dùng.

---

## 2. Mỗi lần bạn muốn đẩy bản cập nhật mới cho tất cả mọi người
1. Tăng số `"version"` trong `package.json` (ví dụ từ `"2.0.0"` lên `"2.1.0"`).
2. Nhấp đúp file **`E:\Tools\fb-group-app\build-update.bat`** → tự sinh ra file nhẹ **`dist\release_assets\app.asar`** (~5MB).
3. Vào GitHub Repo của bạn → mục **Releases** → **Draft a new release**:
   - **Tag:** `v2.1.0`
   - **Attach binaries:** kéo thả file **`app.asar`** vừa tạo vào → bấm **Publish release**.
4. **Xong!** Tất cả các máy đang dùng app khi mở lên (hoặc bấm `🔄 Cập nhật`) sẽ tự hiện thanh xanh **"Có bản cập nhật mới v2.1.0 — [Cập nhật ngay]"**. Họ bấm 1 nút là app tự tải, tự thay và mở lại ngay trong 3 giây mà không mất đăng nhập Facebook.
