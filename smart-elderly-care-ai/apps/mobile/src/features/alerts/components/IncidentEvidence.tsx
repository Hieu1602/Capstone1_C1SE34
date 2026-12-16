/**
 * TỔNG QUAN FILE: IncidentEvidence.tsx (features/alerts/components)
 * - Vai trò: Gom ảnh, clip và đoạn ghi âm của một sự cố để xem ngay trong chi tiết thông báo của Bác sĩ.
 * - Luồng dữ liệu: `incident` -> xin link xem tạm thời qua `resolveIncidentMediaUrl` -> `IncidentEvidenceViewer` + `AudioEvidenceCard`.
 */
import React, { useEffect, useState } from 'react';
import { resolveIncidentMediaUrl } from '../../../services/camera';
import { extractAudioEvidence } from '../utils/alertConfig';
import { AudioEvidenceCard } from './AudioEvidenceCard';
import { IncidentEvidenceViewer } from './IncidentEvidenceViewer';

/** Chỉ hiện với sự cố do camera hoặc micro ghi nhận; sự cố sinh hiệu có bằng chứng là chính chỉ số đo. */
export const IncidentEvidence: React.FC<{ incident: any; isDarkMode: boolean; colors: any }> = ({
  incident,
  isDarkMode,
  colors,
}) => {
  const [viewMode, setViewMode] = useState<'ai_box' | 'video'>('ai_box');
  const [media, setMedia] = useState<{ img: string | null; video: string | null }>({ img: null, video: null });
  const { thumbnail_url: thumb, video_clip_url: clip, device_id: deviceId } = incident;

  useEffect(() => {
    let active = true;
    Promise.all([resolveIncidentMediaUrl(thumb, deviceId), resolveIncidentMediaUrl(clip, deviceId)]).then(
      ([img, video]) => active && setMedia({ img, video })
    );
    return () => {
      active = false;
    };
  }, [thumb, clip, deviceId]);

  const audio = extractAudioEvidence(incident);
  const isCameraAlert = String(incident.alert_type).includes('FALL_DETECTED') || Boolean(audio || thumb || clip);
  if (!isCameraAlert) return null;

  return (
    <>
      <IncidentEvidenceViewer
        incident={incident}
        viewMode={viewMode}
        setViewMode={setViewMode}
        evidenceImg={media.img}
        videoUrl={media.video}
        onImageError={() => setMedia((prev) => ({ ...prev, img: null }))}
        isDarkMode={isDarkMode}
        colors={colors}
      />
      {audio && <AudioEvidenceCard audio={audio} deviceId={deviceId} isDarkMode={isDarkMode} colors={colors} />}
    </>
  );
};
