# FB Scanner Pro (v2.0.0)

Ứng dụng Desktop (Electron) tích hợp trình duyệt Facebook ngay trong app, hỗ trợ:
1. **Quét Hội Nhóm Facebook:**
   - Chọn nhiều từ khóa dạng **Pill Button** (điều kiện AND: bài viết phải chứa đồng thời tất cả từ khóa đang chọn).
   - Lọc trùng nội dung copy-paste, tự động bấm *"Xem thêm"*, quét liên tục đến khi người dùng bấm Dừng.
   - Cache lưu tự động theo từng **Đợt** (`Đợt 1`, `Đợt 2`, `Đợt 3`...), xuất Excel (`.csv`) và Markdown AI (`.md`).
2. **Quét Trang Cá Nhân (Hồ Sơ Khách Hàng AI):**
   - Trích xuất tiểu sử/giới thiệu, bài đăng, ảnh gốc và link video/reel.
   - Xuất trọn gói thư mục `HO_SO_<Ten_Khach>_YYYY-MM-DD/` gồm `HO_SO_AI.md` (có sẵn Prompt phân tích khách hàng cho AI Agent), `du_lieu.json` và thư mục `images/`.
3. **Tự động cập nhật từ xa qua GitHub Releases:**
   - Tải nóng file `app.asar` (~5MB) trong vài giây, tự khởi động lại và giữ nguyên 100% phiên đăng nhập Facebook.

## Quy ước phân nhánh (Branches)
- `main`: Phiên bản ổn định đang phát hành chính thức.
- `release/v2.0.0`: Nhánh phát hành cố định của bản **v2.0.0** (tương ứng Tag & Release `v2.0.0`).
- `develop`: Nhánh phát triển tính năng mới cho bản tiếp theo (`v2.1.0`...).

## Quy trình phát hành bản cập nhật mới
1. Chỉnh sửa code trên nhánh `develop` → tăng `"version"` trong `package.json`.
2. Merge vào `main`, tạo nhánh `release/vX.Y.Z` và tag `vX.Y.Z`.
3. Chạy `build-update.bat` để xuất `dist\release_assets\app.asar` rồi tải lên **GitHub Releases** của tag `vX.Y.Z`.
