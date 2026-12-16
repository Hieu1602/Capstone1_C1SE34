/**
 * TỔNG QUAN FILE: vitalAlerts.ts (apps/mobile/src/i18n)
 * - Vai trò: Dịch câu cảnh báo sinh hiệu do backend soạn (`alert_texts.py`, `ingestion.py`) sang tiếng Anh, giữ nguyên tên và số đo.
 * - Lưu ý: đổi câu chữ ở backend thì sửa bảng này; còn cụm nào chưa dịch được thì giữ nguyên câu tiếng Việt.
 */

const PHRASES: [RegExp, string][] = [
  // Lời khuyên
  [/Hãy đến kiểm tra ngay, chỉnh lại vòng đeo và đo lại; gọi 115 nếu cụ khó thở hoặc tím môi\./, 'Check on them now, adjust the band and measure again; call 115 if they are short of breath or have blue lips.'],
  [/Hãy đến kiểm tra ngay; gọi 115 nếu cụ đau ngực, khó thở hoặc lơ mơ\./, 'Check on them now; call 115 if they have chest pain, are short of breath or drowsy.'],
  [/Hãy đến kiểm tra ngay; gọi 115 nếu cụ choáng, ngất hoặc lơ mơ\./, 'Check on them now; call 115 if they are dizzy, faint or drowsy.'],
  [/Hãy đến kiểm tra ngay; gọi 115 nếu cụ khó thở\./, 'Check on them now; call 115 if they are short of breath.'],
  [/Hãy đến bên cụ ngay; gọi 115 nếu cụ khó thở hoặc lơ mơ\./, 'Go to them now; call 115 if they are short of breath or drowsy.'],
  [/Hãy đến bên cụ ngay; gọi 115 nếu cụ không tỉnh táo hoặc khó thở\./, 'Go to them now; call 115 if they are not alert or are short of breath.'],
  [/Hãy cho cụ ngồi nghỉ và kiểm tra ngay; gọi 115 nếu cụ khó thở\./, 'Have them sit down and check on them now; call 115 if they are short of breath.'],
  [/Hãy cho cụ ngồi nghỉ và đo lại sau vài phút\./, 'Have them sit and rest, then measure again in a few minutes.'],
  [/Hãy cho cụ ngồi nghỉ và theo dõi thêm\./, 'Have them sit and rest, and keep watching.'],
  [/Hãy hỏi xem cụ có chóng mặt, mệt không và đo lại\./, 'Ask whether they feel dizzy or tired, then measure again.'],
  [/Hãy hỏi xem cụ có chóng mặt không và đo lại\./, 'Ask whether they feel dizzy, then measure again.'],
  [/Hãy cho cụ nghỉ, uống nước và đo lại bằng nhiệt kế\./, 'Have them rest, drink water and re-check with a thermometer.'],
  [/Hãy đo lại bằng nhiệt kế; nếu đúng là sốt, hãy liên hệ bác sĩ\./, 'Re-check with a thermometer; if it is a fever, contact the doctor.'],
  [/Hãy liên hệ bác sĩ sớm để được đo điện tim\./, 'Contact the doctor soon for an ECG.'],
  [/Hãy theo dõi thêm và báo cho bác sĩ\./, 'Keep watching and tell the doctor.'],
  [/Hãy đến xem cụ thế nào và báo cho bác sĩ\./, 'Check on them and tell the doctor.'],
  [/Hãy sạc pin giúp cụ\./, 'Please charge it for them.'],
  [/Hãy sạc sớm để không gián đoạn theo dõi\./, 'Charge it soon to keep monitoring running.'],
  [/Hãy gọi hỏi xem cụ có ổn không\./, 'Call to check they are all right.'],
  [/Hãy hỏi thăm cụ; hệ thống đang đối chiếu thêm chỉ số\./, 'Check in with them; the system is comparing more readings.'],
  [/Hãy đến kiểm tra ngay\./, 'Check on them now.'],
  // Số đo
  [/nhịp tim tăng nhanh \((\d+) ➔ (\d+) bpm\) trong (\d+) giây/, 'heart rate rose quickly ($1 ➔ $2 bpm) in $3 seconds'],
  [/nhịp tim giảm nhanh \((\d+) ➔ (\d+) bpm\) trong (\d+) giây/, 'heart rate fell quickly ($1 ➔ $2 bpm) in $3 seconds'],
  [/nhịp tim tăng cao lặp lại (\d+) lần trong 60 phút dù đang nghỉ/, 'high heart rate $1 times in 60 minutes while resting'],
  [/nhịp tim cao liên tục (\d+) phút dù đang nghỉ/, 'high heart rate for $1 minutes while resting'],
  [/nhịp tim lên tới (\d+) bpm/, 'heart rate up to $1 bpm'],
  [/thân nhiệt đo ở cổ tay ([\d.]+°C)/, 'wrist temperature $1'],
  [/thân nhiệt ([\d.]+°C)/, 'temperature $1'],
  [/trong khi nhịp tim (\d+) bpm/, 'while heart rate is $1 bpm'],
  [/nhịp tim (\d+) bpm/, 'heart rate $1 bpm'],
  [/oxy máu SpO2 (\d+%)/, 'blood oxygen $1'],
  [/, đã tới mức khẩn cấp \(ngưỡng (\d+) bpm\)/, ', at the emergency level (limit $1 bpm)'],
  [/, vượt ngưỡng (\d+ bpm)/, ', above the $1 limit'],
  [/, dưới ngưỡng (\d+ bpm|\d+%)/, ', below the $1 limit'],
  [/, cả ba đều bất thường/, ', all three abnormal'],
  [/, đều rất thấp/, ', both very low'],
  [/vòng đeo đã hết pin nên tạm ngừng theo dõi sức khỏe/, 'the band is out of battery, so health monitoring is paused'],
  [/vòng đeo còn (\d+%) pin/, 'the band has $1 battery left'],
  [/vòng đeo đã ngoài vùng kết nối hơn (\d+) phút nên tạm ngừng theo dõi/, 'the band has been out of range for over $1 minutes, so monitoring is paused'],
  [/vòng đeo ghi nhận té ngã kèm chỉ số sức khỏe bất thường/, 'the band detected a fall with abnormal readings'],
  [/vòng đeo ghi nhận có thể vừa té ngã/, 'the band detected a possible fall'],
  [/ kèm /, ' with '],
  [/ và /, ' and '],
];

const VIETNAMESE = /[àáảãạăằắẳẵặâầấẩẫậđèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]/i;

/** Dịch câu cảnh báo `<ai>: <số đo>. <lời khuyên>`; trả `null` nếu không phải câu cảnh báo sinh hiệu. */
export function translateVitalAlert(text: string): string | null {
  const match = text.match(/^((?:Cụ|Ông|Bà|Bác|Người đeo) [^:]+): (.+)$/i);
  if (!match) return null;
  const body = PHRASES.reduce((out, [from, to]) => out.replace(from, to), match[2]);
  if (VIETNAMESE.test(body)) return null;
  return `${match[1].replace(/^Người đeo /i, 'Wearer of ').replace(/^(?:Cụ|Ông|Bà|Bác) /i, '')}: ${body}`;
}
