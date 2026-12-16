/**
 * TỔNG QUAN FILE: IncidentEvidence.tsx (apps/doctor-web/src/components/clinical/notifications)
 * - Vai trò: Hiển thị ảnh, clip và đoạn ghi âm mà camera lưu cho một sự cố, ngay trong hộp thoại chi tiết thông báo.
 * - Luồng dữ liệu: `incident` -> `incidentsApi.mediaUrl` xin link xem tạm thời -> thẻ `<img>`, `<video>`, `<audio>`.
 */
import { useEffect, useState } from 'react';
import { Camera } from 'lucide-react';
import { incidentsApi } from '../../../services/api';
import type { Incident } from '../../../types';
import { getAudioEvidence } from '../../../utils/notificationBuilder';

type Media = { image?: string; video?: string; audio?: string };

export function IncidentEvidence({ incident }: { incident: Incident }) {
  const audio = getAudioEvidence(incident.notes);
  const sources: [keyof Media, string | null | undefined][] = [
    ['image', incident.thumbnail_url],
    ['video', incident.video_clip_url],
    ['audio', audio?.url],
  ];
  const key = sources.map(([, url]) => url || '').join('|');
  const [media, setMedia] = useState<Media>({});
  const [status, setStatus] = useState<'loading' | 'ready' | 'denied'>('loading');

  useEffect(() => {
    let active = true;
    setMedia({});
    setStatus('loading');
    Promise.allSettled(
      sources.map(async ([kind, url]) => [kind, url ? await incidentsApi.mediaUrl(url, incident.device_id) : undefined])
    ).then((results) => {
      if (!active) return;
      setMedia(Object.fromEntries(results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))));
      setStatus(results.some((r) => r.status === 'rejected' && r.reason?.response?.status === 403) ? 'denied' : 'ready');
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incident.id, key]);

  const drop = (kind: keyof Media) => () => setMedia((prev) => ({ ...prev, [kind]: undefined }));
  const isEmpty = !media.image && !media.video && !media.audio;

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-4 dark:border-slate-700 dark:bg-slate-800 space-y-3">
      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
        <Camera className="h-3.5 w-3.5 text-blue-500" /> Bằng chứng từ camera
      </p>
      {audio?.heard && (
        <p className="text-xs text-slate-700 dark:text-slate-300">
          Micro nghe được: <span className="font-semibold">&ldquo;{audio.heard}&rdquo;</span>
        </p>
      )}
      {media.image && (
        <img src={media.image} onError={drop('image')} alt="Ảnh lúc xảy ra sự cố" className="w-full rounded-xl" />
      )}
      {media.video && <video src={media.video} onError={drop('video')} controls preload="metadata" className="w-full rounded-xl" />}
      {media.audio && <audio src={media.audio} onError={drop('audio')} controls className="w-full" />}
      {isEmpty && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {status === 'loading'
            ? 'Đang tải bằng chứng...'
            : status === 'denied'
              ? 'Gia đình chưa cấp quyền xem camera cho bác sĩ.'
              : 'Sự cố này không còn ảnh, clip hoặc đoạn ghi âm.'}
        </p>
      )}
    </div>
  );
}
