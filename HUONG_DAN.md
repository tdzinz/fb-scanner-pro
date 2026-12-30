# FB Group Scanner Pro (App Desktop)

App Windows tích hợp sẵn trình duyệt Facebook ngay bên trong cửa sổ (chia 2 khung: **Trái là Facebook**, **Phải là bảng dữ liệu `STT | Link FB | Tiêu đề`**), lưu toàn bộ phiên đăng nhập & dữ liệu trên ổ **`E:\Tools\fb-group-app`**.

## Cách sử dụng
1. Nhấp đúp **`E:\Tools\fb-group-app\start.bat`** để mở App.
2. Đăng nhập Facebook ở khung bên trái *(chỉ cần đăng nhập 1 lần duy nhất, lần sau mở app tự nhớ)*.
3. Vào hội nhóm bạn cần tìm dữ liệu → gõ từ khóa vào ô bên phải → bấm **`Mở tìm kiếm nhóm`**.
4. Bấm **`▶ Quét liên tục`**: App tự bấm mở *"Xem thêm"*, tự cuộn đều và đổ dữ liệu realtime vào bảng **`STT | Link FB | Tiêu đề | Người đăng | SĐT`**.
5. Khi đủ dữ liệu, bấm **`⏹ Dừng`**, rồi chọn:
   - **`Xuất Excel (CSV)`**: mở bằng Excel có đủ cột `STT | Link FB | Tiêu đề | Người đăng | Thời gian | SĐT | Email | Nội dung đầy đủ`.
   - **`Xuất Markdown AI`**: có bảng mục lục `STT | Tiêu đề | Link FB` ở đầu + toàn bộ nội dung bài viết bên dưới để ném thẳng cho AI lọc chính xác và trả về đúng **Link FB** bài bạn cần.
