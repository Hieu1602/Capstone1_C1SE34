/**
 * TỔNG QUAN FILE:
 * - Vai trò: Kịch bản kiểm thử E2E (End-to-End) cho màn hình Đăng nhập (`/login`) của Web Admin SECA.
 * - Ai gọi / Nơi sử dụng: Được Playwright runner thực thi tự động thông qua cấu hình chuẩn
 *   `apps/web/playwright.config.ts` (với `baseURL = http://localhost:3000`, tự bật Vite dev server).
 * - Luồng kiểm thử / Cách hoạt động: Trước mỗi test case (`beforeEach`), trình duyệt luôn điều hướng
 *   về trang `/login`, sau đó lần lượt kiểm tra 3 kịch bản: (1) giao diện hiển thị đầy đủ tiêu đề,
 *   ô nhập liệu và nút đăng nhập; (2) bấm đăng nhập khi bỏ trống thông tin phải hiện thông báo lỗi
 *   validation trên client; (3) nhập sai số điện thoại và mật khẩu phải nhận được hộp thoại cảnh báo
 *   lỗi từ server hoặc giao diện.
 */
// Suite kiểm thử E2E trang đăng nhập Web Admin kiểm tra giao diện, bắt buộc nhập liệu và xử lý sai mật khẩu
import { test, expect } from '@playwright/test';

// Nhóm kiểm thử E2E xác thực đăng nhập Cổng Quản Trị SECA luôn điều hướng về trang login trước mỗi ca
test.describe('SECA Web Admin - Authentication E2E Tests', () => {
  // Hook chạy trước mỗi test case: mở trang /login để đảm bảo mỗi bài test bắt đầu ở trạng thái sạch
  test.beforeEach(async ({ page }) => {
    // Điều hướng trình duyệt tới đường dẫn /login (kết hợp với baseURL trong playwright.config.ts)
    // Navigate to login page
    await page.goto('/login');
  });

  // Kiểm thử hiển thị đầy đủ tiêu đề, mô tả hệ thống và các ô nhập tài khoản trên trang đăng nhập SECA
  // Mục tiêu: Xác nhận các thành phần UI cốt lõi của trang đăng nhập đều render đúng và hiển thị cho người dùng
  test('Hiển thị đầy đủ giao diện Cổng Quản Trị SECA', async ({ page }) => {
    // Kiểm tra logo và tiêu đề: xác nhận thẻ heading chứa chữ "Cổng Quản Trị" và dòng mô tả hệ thống hiển thị
    await expect(page.getByRole('heading', { name: /Cổng Quản Trị/i })).toBeVisible();
    await expect(page.getByText('Hệ thống giám sát y tế thông minh người cao tuổi')).toBeVisible();

    // Xác định vị trí các ô nhập tên đăng nhập, mật khẩu và nút gửi biểu mẫu qua ID / thuộc tính HTML
    // Kiểm tra các trường nhập liệu
    const usernameInput = page.locator('#login-username');
    const passwordInput = page.locator('#login-password');
    const submitBtn = page.locator('button[type="submit"]');

    // Khẳng định cả hai ô input và nút submit đều hiện trên màn hình, đồng thời nút chứa đúng nhãn tiếng Việt kỳ vọng
    await expect(usernameInput).toBeVisible();
    await expect(passwordInput).toBeVisible();
    await expect(submitBtn).toBeVisible();
    await expect(submitBtn).toContainText('Đăng nhập vào Hệ thống');
  });

  // Kiểm thử bấm nút gửi khi bỏ trống form đăng nhập để xác minh hiển thị cảnh báo lỗi xác thực đầu vào
  // Mục tiêu: Đảm bảo client chặn thao tác đăng nhập rỗng và thông báo rõ lý do cho người dùng
  test('Hiển thị thông báo lỗi khi để trống thông tin đăng nhập', async ({ page }) => {
    // Tìm nút submit và bấm trực tiếp khi chưa nhập dữ liệu vào tài khoản lẫn mật khẩu
    const submitBtn = page.locator('button[type="submit"]');
    await submitBtn.click();

    // Tìm hộp thông báo lỗi (role="alert") và kiểm tra nó hiển thị đúng câu nhắc nhở bắt buộc nhập đủ thông tin
    // Thông báo lỗi validation
    const alertBox = page.locator('div[role="alert"]');
    await expect(alertBox).toBeVisible();
    await expect(alertBox).toContainText('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.');
  });

  // Kiểm thử nhập sai số điện thoại và mật khẩu để xác nhận giao diện hiển thị phản hồi lỗi từ máy chủ
  // Mục tiêu: Đảm bảo khi xác thực thất bại, người dùng thấy thông báo lỗi rõ ràng thay vì im lặng hoặc treo trang
  test('Xử lý phản hồi khi nhập sai thông tin đăng nhập', async ({ page }) => {
    // Bước 1: Điền số điện thoại không hợp lệ / không tồn tại và mật khẩu sai vào biểu mẫu đăng nhập
    await page.fill('#login-username', '0999999999');
    await page.fill('#login-password', 'SaiMatKhau123');

    // Bước 2: Bấm nút gửi biểu mẫu để kích hoạt yêu cầu đăng nhập tới backend API
    const submitBtn = page.locator('button[type="submit"]');
    await submitBtn.click();

    // Bước 3: Chờ hộp cảnh báo lỗi (`div[role="alert"]`) xuất hiện (tối đa 10 giây phòng trường hợp mạng chậm)
    // Chờ phản hồi lỗi từ server hoặc giao diện
    const alertBox = page.locator('div[role="alert"]');
    await expect(alertBox).toBeVisible({ timeout: 10000 });
  });
});
