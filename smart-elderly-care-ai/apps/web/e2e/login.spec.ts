// Suite kiểm thử E2E trang đăng nhập Web Admin kiểm tra giao diện, bắt buộc nhập liệu và xử lý sai mật khẩu
import { test, expect } from '@playwright/test';

// Nhóm kiểm thử E2E xác thực đăng nhập Cổng Quản Trị SECA luôn điều hướng về trang login trước mỗi ca
test.describe('SECA Web Admin - Authentication E2E Tests', () => {
  test.beforeEach(async ({ page }) => {
    // Navigate to login page
    await page.goto('/login');
  });

  // Kiểm thử hiển thị đầy đủ tiêu đề, mô tả hệ thống và các ô nhập tài khoản trên trang đăng nhập SECA
  test('Hiển thị đầy đủ giao diện Cổng Quản Trị SECA', async ({ page }) => {
    // Kiểm tra logo và tiêu đề
    await expect(page.getByRole('heading', { name: /Cổng Quản Trị/i })).toBeVisible();
    await expect(page.getByText('Hệ thống giám sát y tế thông minh người cao tuổi')).toBeVisible();

    // Kiểm tra các trường nhập liệu
    const usernameInput = page.locator('#login-username');
    const passwordInput = page.locator('#login-password');
    const submitBtn = page.locator('button[type="submit"]');

    await expect(usernameInput).toBeVisible();
    await expect(passwordInput).toBeVisible();
    await expect(submitBtn).toBeVisible();
    await expect(submitBtn).toContainText('Đăng nhập vào Hệ thống');
  });

  // Kiểm thử bấm nút gửi khi bỏ trống form đăng nhập để xác minh hiển thị cảnh báo lỗi xác thực đầu vào
  test('Hiển thị thông báo lỗi khi để trống thông tin đăng nhập', async ({ page }) => {
    const submitBtn = page.locator('button[type="submit"]');
    await submitBtn.click();

    // Thông báo lỗi validation
    const alertBox = page.locator('div[role="alert"]');
    await expect(alertBox).toBeVisible();
    await expect(alertBox).toContainText('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.');
  });

  // Kiểm thử nhập sai số điện thoại và mật khẩu để xác nhận giao diện hiển thị phản hồi lỗi từ máy chủ
  test('Xử lý phản hồi khi nhập sai thông tin đăng nhập', async ({ page }) => {
    await page.fill('#login-username', '0999999999');
    await page.fill('#login-password', 'SaiMatKhau123');

    const submitBtn = page.locator('button[type="submit"]');
    await submitBtn.click();

    // Chờ phản hồi lỗi từ server hoặc giao diện
    const alertBox = page.locator('div[role="alert"]');
    await expect(alertBox).toBeVisible({ timeout: 10000 });
  });
});
