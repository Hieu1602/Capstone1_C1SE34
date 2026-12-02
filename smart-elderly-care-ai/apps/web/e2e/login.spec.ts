import { test, expect } from '@playwright/test';

test.describe('SECA Web Admin - Authentication E2E Tests', () => {
  test.beforeEach(async ({ page }) => {
    // Navigate to login page
    await page.goto('/login');
  });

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

  test('Hiển thị thông báo lỗi khi để trống thông tin đăng nhập', async ({ page }) => {
    const submitBtn = page.locator('button[type="submit"]');
    await submitBtn.click();

    // Thông báo lỗi validation
    const alertBox = page.locator('div[role="alert"]');
    await expect(alertBox).toBeVisible();
    await expect(alertBox).toContainText('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.');
  });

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
