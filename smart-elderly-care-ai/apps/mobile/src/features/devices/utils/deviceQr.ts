/**
 * TỔNG QUAN FILE:
 * Bộ phân tích mã QR và mã vạch 1D (`parseDeviceQr`) cho quy trình thêm thiết bị mới,
 * chặn địa chỉ MAC và nhận diện mã S/N hoặc mã QR chuẩn SECA/Camera/BLE/Watch.
 */
// Khai báo kiểu ScannedDevice và hàm parseDeviceQr để phân tích mã QR hoặc mã vạch thành thiết bị camera hoặc vòng tay.
export type ScannedDevice = {
  deviceId: string;
  type: 'camera' | 'watch';
  brand?: string;
  mac?: string;
  sn?: string;
  suggestedName?: string;
  username?: string;
  password?: string;
};

// Nhận diện OUI đăng ký của TP-Link Tapo
const TP_LINK_OUIS = ['0CEF15', '50C7BF', '14EBCE', '54AF97', '704F57', 'B0A7B9', 'C006C3'];

// Phân tích chuỗi QR hoặc mã vạch serial thành thông tin camera hoặc vòng tay.
export const parseDeviceQr = (data: string, barcodeType = 'qr'): ScannedDevice | null => {
  // Trả về null ngay lập tức khi chuỗi dữ liệu quét được rỗng để tránh xử lý mã QR không hợp lệ.
  if (!data) return null;
  const raw = data.trim();
  const upper = raw.toUpperCase().replace(/^(S\/N|SN|MAC)[:\s-]+/, '');

  // 1. Kiểm tra nếu là địa chỉ MAC -> Từ chối, chỉ dùng mã S/N làm định danh duy nhất (Zero Risk)
  const cleanMac = upper.replace(/[:-]/g, '');
  // Từ chối chuỗi là địa chỉ MAC 12 ký tự hex để ép buộc chỉ dùng số serial làm định danh duy nhất cho thiết bị.
  if (/^[0-9A-F]{12}$/.test(cleanMac)) {
    return null;
  }

  // 2. Kiểm tra nếu là Serial Number (Code 128 / Code 39 / Code 93 / EAN 13 / QR)
  const is1DBarcode = ['code128', 'code39', 'code93', 'ean13', 'ean8', 'upc_a', 'upc_e', 'itf14', 'codabar'].includes(barcodeType.toLowerCase());
  if (is1DBarcode || /^[0-9]{5}[A-Z0-9]{8,24}$/.test(upper) || /^[A-Z0-9]{10,32}$/.test(upper)) {
    const snPart = upper.split(/[\s/]/)[0];
    if (/^[A-Z0-9]{8,32}$/.test(snPart)) {
      const isTpLink = /^[0-9]{5}[A-Z0-9]{8,15}$/.test(snPart);
      return {
        deviceId: `CAM_SN_${snPart}`,
        type: 'camera',
        brand: isTpLink ? 'TP-Link Tapo' : 'Camera IP',
        sn: snPart,
        suggestedName: isTpLink ? `Camera Tapo (${snPart.slice(-4)})` : `Camera (${snPart.slice(-4)})`,
        username: 'admin123',
        password: 'admin123',
      };
    }
  }

  // 3. Chuỗi QR Code SECA / Camera / BLE
  if (
    upper.length <= 100 &&
    /^(SECA|CAM|CAMERA|BLE|SMARTBAND|WATCH)[-_][A-Z0-9_-]+$/.test(upper)
  ) {
    const isWatch = /^(BLE|SMARTBAND|WATCH)[-_]/.test(upper);
    return {
      deviceId: upper,
      type: isWatch ? 'watch' : 'camera',
      brand: isWatch ? 'Vòng tay thông minh' : 'TP-Link Tapo',
      suggestedName: isWatch ? `Vòng tay ${upper.slice(-4)}` : `Camera An Ninh ${upper.slice(-4)}`,
      username: isWatch ? undefined : 'admin123',
      password: isWatch ? undefined : 'admin123',
    };
  }

  return null;
};
