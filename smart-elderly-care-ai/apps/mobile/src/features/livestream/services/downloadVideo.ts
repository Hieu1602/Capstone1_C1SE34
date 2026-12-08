import { Linking } from "react-native";

/** Tải hoặc mở video lưu trữ trên thiết bị di động thông qua liên kết ngoài. */
export default async function downloadVideo(url: string) {
    await Linking.openURL(url);
}
