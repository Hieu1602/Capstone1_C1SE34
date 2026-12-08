/**
 * TỔNG QUAN FILE: AIAssistantScreen.tsx (apps/mobile/src/features/ai-assistant/screens/AIAssistantScreen.tsx)
 * - Vai trò: Màn hình Trợ lý Sức khỏe AI (Chatbot SmartCare) trên ứng dụng di động, cho phép hỏi đáp bằng chữ hoặc
 *   giọng nói, xem lại các phiên trò chuyện cũ qua thanh Sidebar trượt mượt, và nghe AI đọc phản hồi bằng tiếng Việt (TTS).
 * - Nơi sử dụng: Tab Trợ lý AI trong `apps/mobile`.
 * - Luồng dữ liệu: Gọi `chatbotApi` (`/chatbot/sessions`, `/chatbot/chat`, `/chatbot/transcribe-audio`) ->
 *   render từng tin nhắn qua các sub-component `memo` (`ChatMessageRow`, `FormattedAIMarkdown`) để tránh lag khi gõ phím.
 * - Tối ưu hóa gốc:
 *   - Tải tức thì trên Expo Go: Loại bỏ top-level native modules & Modal window lag
 *   - Memoized Components: ChatMessageRow & Markdown Renderer không re-render khi gõ chữ
 *   - Zero-Modal Drawer: Sidebar trượt mượt mà 60fps qua Animated.View in-tree
 *   - Tích hợp giọng đọc AI tiếng Việt (TTS qua expo-speech)
 *   - Tuân thủ nghiêm ngặt React Hook Rules (không gọi hook trong try/catch)
 */

import React, { useState, useRef, useEffect, useCallback, useMemo, memo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  Alert,
  Platform,
  Animated,
  ActivityIndicator,
  KeyboardAvoidingView,
  Keyboard,
  StatusBar,
  Image,
  Modal,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Speech from 'expo-speech';
import { AudioModule, requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio';

import AIBotIcon from '../../../components/AIBotIcon';
import { useAuthStore } from '../../../store/useAuthStore';
import { useTheme } from '../../../store/useThemeStore';
import { chatbotApi, usersApi } from '../../../services/api';
import { resolveAvatarUrl } from '../../auth/hooks/useProfileManager';

/** Cấu trúc dữ liệu cho một tin nhắn trong khung chat Trợ lý AI. */
export interface ChatMessage {
  /** ID duy nhất của tin nhắn. */
  id: string;
  /** Người gửi tin nhắn (`'user'` là người dùng, `'ai'` là Trợ lý SmartCare). */
  sender: 'user' | 'ai';
  /** Nội dung văn bản hoặc Markdown của tin nhắn. */
  text: string;
  /** Chuỗi thời gian hiển thị dưới bong bóng chat. */
  timestamp: string;
  /** Đánh dấu tin nhắn báo lỗi kết nối AI (ẩn nút đọc giọng nói). */
  isError?: boolean;
}

/** Cấu trúc một phiên trò chuyện cũ hiển thị trong Sidebar lịch sử chat. */
export interface HistoryChat {
  /** UUID của phiên chat trên backend. */
  id: string;
  /** Tiêu đề tóm tắt phiên chat (thường là 30 ký tự đầu của câu hỏi đầu tiên). */
  title: string;
  /** Danh sách tin nhắn thuộc phiên chat này. */
  messages: ChatMessage[];
  /** Thời điểm cập nhật gần nhất. */
  updated_at?: string;
  /** Thời điểm tạo phiên. */
  created_at?: string;
}

// Danh sách gợi ý câu hỏi nhanh ban đầu
const PROMPT_SUGGESTIONS = [
  { icon: 'heart-outline', text: 'Kiểm tra nhịp tim & SpO₂ hiện tại' },
  { icon: 'body-outline', text: 'Tình trạng té ngã hôm nay thế nào?' },
  { icon: 'medkit-outline', text: 'Hướng dẫn sơ cứu khi người già bị ngã' },
] as const;

const MODEL_NAME = 'SmartCare Flash 1';

// ----------------------------------------------------------------------------
// Memoized Markdown Renderer cho tin nhắn AI (tránh re-split regex khi gõ phím)
// ----------------------------------------------------------------------------
interface FormattedAIMarkdownProps {
  content: string;
  isDarkMode: boolean;
  textPrimary: string;
}

/**
 * Component render văn bản Markdown nhẹ (`**in đậm**`, `*in nghiêng*`) cho câu trả lời của AI,
 * được bọc `React.memo` để tránh phân tích lại regex khi người dùng đang gõ tin nhắn mới.
 */
const FormattedAIMarkdown = memo(({ content, isDarkMode, textPrimary }: FormattedAIMarkdownProps) => {
  // Tách nội dung phản hồi Markdown thành từng dòng và đoạn nhấn mạnh (**bold**, *italic*)
  const renderedLines = useMemo(() => {
    const lines = content.split('\n');
    return lines.map((line, lIdx) => {
      if (!line.trim()) return <View key={lIdx} style={{ height: 6 }} />;
      const parts = line.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g);
      return (
        <Text
          key={lIdx}
          style={[
            styles.msgText,
            styles.aiMsgText,
            isDarkMode && { color: textPrimary },
          ]}
        >
          {parts.map((part, pIdx) => {
            if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
              return (
                <Text
                  key={pIdx}
                  style={{
                    fontWeight: '700',
                    color: isDarkMode ? '#38BDF8' : '#0284C7',
                  }}
                >
                  {part.slice(2, -2)}
                </Text>
              );
            }
            if (part.startsWith('*') && part.endsWith('*') && part.length >= 3) {
              return (
                <Text
                  key={pIdx}
                  style={{
                    fontStyle: 'italic',
                    color: isDarkMode ? '#94A3B8' : '#64748B',
                  }}
                >
                  {part.slice(1, -1)}
                </Text>
              );
            }
            return part;
          })}
        </Text>
      );
    });
  }, [content, isDarkMode, textPrimary]);

  return <View style={{ gap: 4 }}>{renderedLines}</View>;
});

// ----------------------------------------------------------------------------
// Memoized Row cho từng tin nhắn (Tăng tốc cuộn và gõ phím)
// ----------------------------------------------------------------------------
interface ChatMessageRowProps {
  message: ChatMessage;
  isDarkMode: boolean;
  colors: any;
  onSpeak?: (msgId: string, text: string) => void;
  isSpeaking?: boolean;
}

/**
 * Component hiển thị một dòng bong bóng tin nhắn (Người dùng bên phải, Trợ lý AI bên trái kèm nút đọc TTS),
 * được bọc `React.memo` để tối ưu hiệu năng cuộn danh sách dài.
 */
const ChatMessageRow = memo(
  ({ message, isDarkMode, colors, onSpeak, isSpeaking }: ChatMessageRowProps) => {
    const isUser = message.sender === 'user';

    return (
      <View style={[styles.msgRow, isUser ? styles.userRow : styles.aiRow]}>
        {!isUser && (
          <View style={styles.aiAvatarSmall}>
            <AIBotIcon size={24} />
          </View>
        )}

        <View
          style={[
            styles.bubble,
            isUser
              ? styles.userBubble
              : [styles.aiBubble, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }],
          ]}
        >
          {isUser ? (
            <Text style={[styles.msgText, styles.userMsgText]}>{message.text}</Text>
          ) : (
            <FormattedAIMarkdown
              content={message.text}
              isDarkMode={isDarkMode}
              textPrimary={colors.textPrimary}
            />
          )}

          <View style={styles.bubbleFooter}>
            <Text
              style={[
                styles.timeText,
                isUser
                  ? styles.userTimeText
                  : [styles.aiTimeText, isDarkMode && { color: colors.textMuted || '#94A3B8' }],
              ]}
            >
              {message.timestamp}
            </Text>

            {!isUser && !message.isError && onSpeak && (
              <TouchableOpacity
                onPress={() => onSpeak(message.id, message.text)}
                style={styles.speakBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                activeOpacity={0.7}
                accessibilityLabel="Đọc nội dung tư vấn AI"
              >
                <Ionicons
                  name={isSpeaking ? 'volume-high' : 'volume-medium-outline'}
                  size={16}
                  color={isSpeaking ? '#0284C7' : isDarkMode ? '#94A3B8' : '#64748B'}
                />
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>
    );
  }
);

/**
 * Màn hình chính của Trợ lý Sức khỏe AI (hỗ trợ hỏi đáp văn bản, ghi âm giọng nói, đọc phản hồi và lịch sử phiên chat).
 *
 * @param props Props điều hướng React Navigation (`navigation`).
 * @returns Giao diện màn hình Trợ lý AI hoàn chỉnh kèm Sidebar lịch sử trò chuyện.
 */
export default function AIAssistantScreen({ navigation }: any) {
  const { isDarkMode, colors } = useTheme();
  const { userName, full_name, avatarUrl, avatar_url, setProfile, setAvatar } = useAuthStore();
  const displayName = full_name || userName || 'Người dùng';
  const [avatarError, setAvatarError] = useState(false);
  // Chuẩn hóa đường dẫn ảnh đại diện hợp lệ từ store (bỏ qua URL blob tạm thời)
  const userAvatarUri = useMemo(() => {
    const raw = avatarUrl || avatar_url;
    return raw && !raw.startsWith('blob:') ? resolveAvatarUrl(raw) : null;
  }, [avatarUrl, avatar_url]);

  // Đặt lại cờ lỗi tải ảnh đại diện mỗi khi đường dẫn ảnh của người dùng thay đổi.
  useEffect(() => {
    setAvatarError(false);
  }, [userAvatarUri]);

  // Gọi API lấy thông tin hồ sơ người dùng hiện tại để đồng bộ tên và ảnh đại diện.
  useEffect(() => {
    usersApi
      .getMe()
      .then((res) => {
        const u = res?.data;
        if (!u) return;
        setProfile({ avatar_url: u.avatar_url, full_name: u.full_name });
        setAvatar(u.avatar_url || '');
      })
      .catch(() => {});
  }, [setProfile, setAvatar]);

  // State điều khiển Drawer Sidebar (In-tree, Không dùng Modal nặng)
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const slideAnim = useRef(new Animated.Value(-340)).current;
  const backdropAnim = useRef(new Animated.Value(0)).current;

  // Refs & Chat State
  const scrollViewRef = useRef<any>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [historyChats, setHistoryChats] = useState<HistoryChat[]>([]);
  const currentSessionIdRef = useRef<string | null>(null);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);

  // Cập nhật đồng thời ref và state lưu ID phiên trò chuyện AI hiện tại
  const setSessionId = useCallback((id: string | null) => {
    currentSessionIdRef.current = id;
    setCurrentSessionId(id);
  }, []);

  const [isSearching, setIsSearching] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [quickSuggestions, setQuickSuggestions] = useState<string[]>([]);
  const [deleteConfirmChat, setDeleteConfirmChat] = useState<{ id: string; title: string } | null>(null);
  const [isDeletingChat, setIsDeletingChat] = useState(false);

  // Giọng đọc AI (TTS)
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  // Ghi âm giọng nói (STT - Speech to Text)
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const recorderRef = useRef<any>(null);
  const recordingTimerRef = useRef<any>(null);

  const insets = useSafeAreaInsets();

  // Chiều cao bàn phím iOS an toàn (Không dùng try/catch hook)
  const keyboardVerticalOffset = Platform.OS === 'ios' ? 88 : 0;
  const [androidKeyboardHeight, setAndroidKeyboardHeight] = useState(0);

  // Bù khoảng thụt do thanh điều hướng Android (navigation bar) và tạo khoảng thở trên bàn phím
  const androidKeyboardPadding = useMemo(() => {
    if (androidKeyboardHeight <= 0) return 0;
    // Bù thêm chiều cao thanh điều hướng (thường từ 24-48dp) + 12dp khoảng thở phía trên bàn phím
    return androidKeyboardHeight + Math.max(insets.bottom, 28) + 12;
  }, [androidKeyboardHeight, insets.bottom]);

  // Lắng nghe sự kiện bàn phím xuất hiện/ẩn để đẩy thanh chat input lên trên Android & tự động cuộn
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, (e) => {
      if (Platform.OS === 'android') {
        const h = e.endCoordinates ? e.endCoordinates.height : 0;
        if (h > 0) {
          setAndroidKeyboardHeight(h);
        }
      }
      setTimeout(() => {
        scrollViewRef.current?.scrollToEnd({ animated: true });
      }, 80);
    });

    const hideSub = Keyboard.addListener(hideEvent, () => {
      if (Platform.OS === 'android') {
        setAndroidKeyboardHeight(0);
      }
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Tự động dừng TTS & Audio Recorder khi unmount
  useEffect(() => {
    return () => {
      Speech.stop().catch(() => {});
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      if (recorderRef.current) {
        // Dừng bộ ghi âm an toàn khi thoát màn hình để tránh rò rỉ micro và bỏ qua lỗi nếu đã dừng
        try {
          recorderRef.current.stop();
        } catch (_) {}
      }
    };
  }, []);

  // Điều khiển đọc giọng nói AI (TTS tiếng Việt)
  const handleSpeak = useCallback(
    async (msgId: string, text: string) => {
      // Kiểm tra trạng thái đọc TTS hiện tại để dừng phát khi bấm lại cùng tin nhắn và bắt lỗi phát âm
      try {
        const isSpeaking = await Speech.isSpeakingAsync();
        if (isSpeaking && speakingMessageId === msgId) {
          await Speech.stop();
          setSpeakingMessageId(null);
          return;
        }

        await Speech.stop();
        setSpeakingMessageId(msgId);

        // Làm sạch ký tự markdown trước khi đọc
        const cleanText = text.replace(/[*_#`]/g, '').trim();

        Speech.speak(cleanText, {
          language: 'vi-VN',
          pitch: 1.0,
          rate: 0.95,
          onDone: () => setSpeakingMessageId(null),
          onError: () => setSpeakingMessageId(null),
          onStopped: () => setSpeakingMessageId(null),
        });
      } catch (err) {
        console.warn('[Speech] Lỗi phát âm:', err);
        setSpeakingMessageId(null);
      }
    },
    [speakingMessageId]
  );

  // Tải danh sách phiên chat từ Database (PostgreSQL) - Tự động loại bỏ trùng lặp
  const fetchSessions = useCallback(async () => {
    // Gọi API lấy danh sách phiên chat từ DB, lọc trùng theo ID và bắt lỗi khi tải lịch sử thất bại
    try {
      const res = await chatbotApi.getSessions();
      if (Array.isArray(res.data)) {
        const uniqueMap = new Map<string, HistoryChat>();
        for (const s of res.data) {
          if (!uniqueMap.has(s.id)) {
            uniqueMap.set(s.id, {
              id: s.id,
              title: s.title || 'Cuộc trò chuyện',
              messages: [],
              updated_at: s.updated_at,
              created_at: s.created_at,
            });
          }
        }
        setHistoryChats(Array.from(uniqueMap.values()));
      }
    } catch (err) {
      console.warn('[Chatbot] Lỗi tải lịch sử từ DB:', err);
    }
  }, []);

  // Khôi phục phiên chat gần nhất khi mở màn hình để tiếp tục cuộc trò chuyện trong cùng 1 phiên
  const hasLoadedInitialSessionRef = useRef(false);
  // Khôi phục phiên chat gần nhất đúng một lần khi mở màn hình để tiếp tục cuộc trò chuyện cũ
  useEffect(() => {
    if (hasLoadedInitialSessionRef.current) return;
    hasLoadedInitialSessionRef.current = true;

    (async () => {
      // Tải danh sách phiên cùng chi tiết hội thoại mới nhất và bắt lỗi khi khôi phục phiên chat từ máy chủ
      try {
        const res = await chatbotApi.getSessions();
        if (Array.isArray(res.data) && res.data.length > 0) {
          const uniqueMap = new Map<string, HistoryChat>();
          for (const s of res.data) {
            if (!uniqueMap.has(s.id)) {
              uniqueMap.set(s.id, {
                id: s.id,
                title: s.title || 'Cuộc trò chuyện',
                messages: [],
                updated_at: s.updated_at,
                created_at: s.created_at,
              });
            }
          }
          const list = Array.from(uniqueMap.values());
          setHistoryChats(list);

          // Nếu chưa chọn phiên nào, tự động tiếp tục phiên gần nhất
          if (!currentSessionIdRef.current && list.length > 0) {
            const latest = list[0];
            setSessionId(latest.id);
            const detailRes = await chatbotApi.getSessionDetail(latest.id);
            if (detailRes.data?.messages && detailRes.data.messages.length > 0) {
              const loadedMsgs: ChatMessage[] = detailRes.data.messages.map((m: any) => ({
                id: m.id || String(Date.now()),
                sender: m.sender,
                text: m.text,
                timestamp: m.created_at
                  ? new Date(m.created_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
                  : '',
                isError: m.is_error,
              }));
              setMessages(loadedMsgs);
            }
          }
        }
      } catch (err) {
        console.warn('[Chatbot] Lỗi khôi phục phiên chat gần nhất:', err);
      }
    })();
  }, [setSessionId]);

  // Mở Sidebar mượt mà (60fps với Native Driver)
  const openSidebar = useCallback(() => {
    Keyboard.dismiss();
    fetchSessions();
    setIsSidebarOpen(true);
    Animated.parallel([
      Animated.timing(backdropAnim, {
        toValue: 1,
        duration: 220,
        useNativeDriver: Platform.OS !== 'web',
      }),
      Animated.spring(slideAnim, {
        toValue: 0,
        bounciness: 0,
        speed: 18,
        useNativeDriver: Platform.OS !== 'web',
      }),
    ]).start();
  }, [backdropAnim, fetchSessions, slideAnim]);

  // Đóng Sidebar
  const closeSidebar = useCallback(() => {
    Animated.parallel([
      Animated.timing(backdropAnim, {
        toValue: 0,
        duration: 180,
        useNativeDriver: Platform.OS !== 'web',
      }),
      Animated.timing(slideAnim, {
        toValue: -340,
        duration: 180,
        useNativeDriver: Platform.OS !== 'web',
      }),
    ]).start(() => {
      setIsSidebarOpen(false);
    });
  }, [backdropAnim, slideAnim]);

  // Chọn cuộc trò chuyện từ lịch sử (Tải chi tiết từ DB)
  const handleOpenHistoryChat = useCallback(
    async (chat: HistoryChat) => {
      setSessionId(chat.id);
      setQuickSuggestions([]);
      closeSidebar();

      // Nếu đã có tin nhắn trong bộ nhớ cache
      if (chat.messages && chat.messages.length > 0) {
        setMessages(chat.messages);
        return;
      }

      // Tải tin nhắn chi tiết từ Database
      setIsLoading(true);
      // Tải chi tiết tin nhắn của phiên chat đã chọn từ DB, lưu cache và bắt lỗi kết nối máy chủ
      try {
        const res = await chatbotApi.getSessionDetail(chat.id);
        if (res.data?.messages) {
          const loadedMsgs: ChatMessage[] = res.data.messages.map((m: any) => ({
            id: m.id || String(Date.now()),
            sender: m.sender,
            text: m.text,
            timestamp: m.created_at
              ? new Date(m.created_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
              : '',
            isError: m.is_error,
          }));
          setMessages(loadedMsgs);
          setHistoryChats((prev) =>
            prev.map((c) => (c.id === chat.id ? { ...c, messages: loadedMsgs } : c))
          );
        }
      } catch (err) {
        console.warn('[Chatbot] Lỗi tải chi tiết phiên chat từ DB:', err);
      } finally {
        setIsLoading(false);
      }
    },
    [closeSidebar, setSessionId]
  );

  // Bắt đầu cuộc trò chuyện mới
  const handleNewChat = useCallback(() => {
    setSessionId(null);
    setMessages([]);
    setQuickSuggestions([]);
    setInputText('');
    setSearchQuery('');
    setIsSearching(false);
    closeSidebar();
    fetchSessions();
  }, [closeSidebar, fetchSessions, setSessionId]);

  // Xoá cuộc trò chuyện khỏi DB và danh sách hiển thị
  const executeDeleteHistoryChat = useCallback(
    async (sessionId: string) => {
      // Gọi API xóa phiên chat trên máy chủ, cập nhật danh sách và hiển thị thông báo lỗi nếu xóa thất bại
      try {
        await chatbotApi.deleteSession(sessionId);
        setHistoryChats((prev) => prev.filter((c) => c.id !== sessionId));
        if (currentSessionIdRef.current === sessionId) {
          setSessionId(null);
          setMessages([]);
        }
      } catch (err: any) {
        console.warn('[Chatbot] Lỗi xoá cuộc trò chuyện:', err);
        const errMsg = err?.response?.data?.detail || 'Không thể xoá cuộc trò chuyện. Vui lòng thử lại sau.';
        // Phân nhánh hiển thị cảnh báo lỗi xóa phiên chat bằng window.alert trên web hoặc Alert trên thiết bị di động
        if (Platform.OS === 'web') {
          if (typeof window !== 'undefined') window.alert(errMsg);
        } else {
          Alert.alert('Lỗi', errMsg);
        }
      }
    },
    [setSessionId]
  );

  // Mở hộp thoại xác nhận xóa cuộc trò chuyện (UI đồng bộ cả Native & Web)
  const handleDeleteHistoryChat = useCallback((sessionId: string, sessionTitle?: string) => {
    setDeleteConfirmChat({
      id: sessionId,
      title: (sessionTitle || '').trim() || 'cuộc trò chuyện này',
    });
  }, []);

  // Xác nhận xóa hẳn phiên chat lịch sử đang chọn và đóng hộp thoại xác nhận
  const confirmDeleteHistoryChat = useCallback(async () => {
    if (!deleteConfirmChat || isDeletingChat) return;
    setIsDeletingChat(true);
    // Thực thi xóa phiên chat đã xác nhận, đóng hộp thoại và luôn mở khóa trạng thái đang xóa trong finally
    try {
      await executeDeleteHistoryChat(deleteConfirmChat.id);
      setDeleteConfirmChat(null);
    } finally {
      setIsDeletingChat(false);
    }
  }, [deleteConfirmChat, isDeletingChat, executeDeleteHistoryChat]);

  // Gửi tin nhắn đến Chatbot RAG API
  const handleSend = useCallback(
    async (customText?: string) => {
      const textToSend = (customText || inputText).trim();
      if (!textToSend || isLoading) return;

      const userMsg: ChatMessage = {
        id: Date.now().toString(),
        sender: 'user',
        text: textToSend,
        timestamp: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
      };
      setMessages((prev) => [...prev, userMsg]);
      // Luôn xoá nội dung ô input và gợi ý cũ ngay sau khi tin nhắn được đưa vào danh sách gửi
      setInputText('');
      setQuickSuggestions([]);

      setIsLoading(true);
      // Gửi câu hỏi kèm ngữ cảnh lên AI backend và bắt lỗi 503 hoặc mất mạng để hiển thị thông báo thay thế
      try {
        const activeSessionId = currentSessionIdRef.current;
        const response = await chatbotApi.chat({
          message: textToSend,
          session_id: activeSessionId || undefined,
          context_window: 8,
        });

        if (response.data?.session_id) {
          setSessionId(response.data.session_id);
        }

        const reply = response.data?.answer || 'Tôi đã nhận được câu hỏi nhưng chưa có câu trả lời.';
        const aiMsg: ChatMessage = {
          id: (Date.now() + 1).toString(),
          sender: 'ai',
          text: reply,
          timestamp: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
        };
        setMessages((prev) => [...prev, aiMsg]);

        // Cập nhật các gợi ý lựa chọn nhanh (hỏi lại để dò) từ phản hồi AI
        const sugs = response.data?.suggested_actions?.length
          ? response.data.suggested_actions
          : response.data?.suggested_questions;
        if (Array.isArray(sugs) && sugs.length > 0) {
          setQuickSuggestions(sugs);
        } else {
          setQuickSuggestions([]);
        }

        fetchSessions();
      } catch (error: any) {
        const isOffline =
          error?.response?.status === 503 ||
          error?.code === 'ECONNREFUSED' ||
          error?.message?.includes('Network Error');

        const errorMsg: ChatMessage = {
          id: (Date.now() + 1).toString(),
          sender: 'ai',
          text: isOffline
            ? '⚠️ Không thể kết nối đến máy chủ Backend. Vui lòng kiểm tra lại mạng hoặc thử lại sau.'
            : `⚠️ Lỗi kết nối AI: ${error?.response?.data?.detail || error?.message}`,
          timestamp: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
          isError: false,
        };
        setMessages((prev) => [...prev, errorMsg]);
      } finally {
        setIsLoading(false);
      }
    },
    [fetchSessions, inputText, isLoading, setSessionId]
  );

  // Dừng ghi âm và gửi lên Backend STT xử lý
  const stopAndSendVoiceRecording = useCallback(
    async (cancel = false, customRecorder?: any) => {
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
      const rec = customRecorder || recorderRef.current;
      recorderRef.current = null;
      setIsRecording(false);
      setRecordingDuration(0);

      if (!rec) return;

      // Dừng ghi âm, đóng gói tệp âm thanh gửi lên API chuyển giọng nói và bắt lỗi nhận diện STT
      try {
        await rec.stop();
        const uri = rec.uri;

        if (cancel || !uri) return;

        setIsTranscribing(true);
        const formData = new FormData();
        const filename = uri.split('/').pop() || 'voice_recording.wav';
        const match = /\.(\w+)$/.exec(filename);
        const type = match ? `audio/${match[1]}` : 'audio/wav';

        formData.append('file', { uri, name: filename, type } as any);

        const res = await chatbotApi.transcribeAudio(formData);

        // Kiểm tra kết quả STT thành công để tự động gửi câu hỏi hoặc báo người dùng thử nói rõ hơn
        if (res.data?.status === 'success' && res.data?.text) {
          const transcribedText = res.data.text.trim();
          handleSend(transcribedText);
        } else {
          Alert.alert(
            'Nhận diện giọng nói',
            res.data?.message || 'Không thể nhận diện được câu hỏi. Bạn hãy thử nói to và rõ hơn nhé.'
          );
        }
      } catch (err: any) {
        console.warn('[Voice STT] Lỗi nhận diện giọng nói:', err);
        Alert.alert(
          'Lỗi giọng nói',
          'Không thể nhận diện giọng nói: ' +
            (err?.response?.data?.detail || err?.message || 'Lỗi kết nối đến máy chủ AI.')
        );
      } finally {
        setIsTranscribing(false);
      }
    },
    [handleSend]
  );

  // Xử lý Voice Input an toàn
  const startVoiceRecording = useCallback(async () => {
    // 1. Web: Hỗ trợ Web Speech API
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (SpeechRecognition) {
        // Khởi tạo Web Speech API nhận diện giọng nói tiếng Việt trên trình duyệt và bắt lỗi để tắt trạng thái ghi âm
        try {
          const recognition = new SpeechRecognition();
          recognition.lang = 'vi-VN';
          recognition.continuous = false;
          recognition.interimResults = false;

          setIsRecording(true);
          recognition.onresult = (event: any) => {
            const transcript = event.results?.[0]?.[0]?.transcript;
            if (transcript) {
              handleSend(transcript.trim());
            }
            setIsRecording(false);
          };
          recognition.onerror = () => setIsRecording(false);
          recognition.onend = () => setIsRecording(false);
          recognition.start();
          return;
        } catch (e) {
          console.warn('Web Speech API failed:', e);
          setIsRecording(false);
        }
      }
    }

    // Nếu đang ghi âm mà nhấn lại nút mic -> Dừng và gửi
    if (isRecording) {
      await stopAndSendVoiceRecording(false);
      return;
    }

    // 2. Mobile App (Android / iOS): Sử dụng AudioRecorder của expo-audio
    try {
      const perm = await requestRecordingPermissionsAsync();
      // Chặn ghi âm và nhắc người dùng cấp quyền micro trong Cài đặt khi thiết bị chưa cho phép truy cập
      if (!perm?.granted) {
        Alert.alert(
          'Quyền Microphone',
          'Vui lòng cấp quyền truy cập micro trong Cài đặt để đặt câu hỏi bằng giọng nói cho Trợ lý AI.'
        );
        return;
      }

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });

      const recorder = new AudioModule.AudioRecorder({
        extension: '.wav',
        sampleRate: 16000,
        numberOfChannels: 1,
        bitRate: 128000,
        android: { extension: '.wav', outputFormat: 'default', audioEncoder: 'default' },
        ios: {
          extension: '.wav',
          outputFormat: 'lpcm',
          audioQuality: 32,
          linearPCMBitDepth: 16,
          linearPCMIsBigEndian: false,
          linearPCMIsFloat: false,
        },
      });

      await recorder.prepareToRecordAsync();
      recorder.record();
      recorderRef.current = recorder;
      setIsRecording(true);
      setRecordingDuration(0);

      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = setInterval(() => {
        setRecordingDuration((prev) => {
          if (prev >= 25) {
            stopAndSendVoiceRecording(false, recorder);
            return 25;
          }
          return prev + 1;
        });
      }, 1000);
    } catch (err: any) {
      console.warn('Lỗi khởi động ghi âm:', err);
      Alert.alert('Lỗi micro', 'Không thể khởi động ghi âm: ' + (err.message || 'Vui lòng thử lại.'));
      setIsRecording(false);
    }
  }, [isRecording, handleSend, stopAndSendVoiceRecording]);

  // Lọc lịch sử trò chuyện (memoized)
  const filteredChats = useMemo(() => {
    if (!searchQuery.trim()) return historyChats;
    const q = searchQuery.toLowerCase();
    return historyChats.filter(
      (chat) => chat.title.toLowerCase().includes(q) || chat.messages.some((m) => m.text.toLowerCase().includes(q))
    );
  }, [historyChats, searchQuery]);

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: isDarkMode ? colors.background : '#FFFFFF' }]} edges={['top']}>
      <StatusBar
        barStyle={isDarkMode ? 'light-content' : 'dark-content'}
        
      />

      {/* 1. Top Navigation Bar */}
      <View style={[styles.topBar, isDarkMode && { backgroundColor: colors.background, borderBottomColor: colors.border }]}>
        <TouchableOpacity
          style={styles.iconBtn}
          onPress={openSidebar}
          activeOpacity={0.7}
          accessibilityLabel="Mở danh sách trò chuyện"
        >
          <Ionicons name="menu-outline" size={26} color={isDarkMode ? colors.textPrimary : '#0F172A'} />
        </TouchableOpacity>

        <View style={[styles.modelBadge, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.modelDot} />
          <Text style={[styles.modelText, isDarkMode && { color: colors.textPrimary }]} numberOfLines={1}>
            {MODEL_NAME}
          </Text>
        </View>

        <TouchableOpacity
          style={styles.iconBtn}
          onPress={handleNewChat}
          activeOpacity={0.7}
          accessibilityLabel="Cuộc trò chuyện mới"
        >
          <Ionicons name="create-outline" size={22} color={isDarkMode ? colors.textPrimary : '#0F172A'} />
        </TouchableOpacity>
      </View>

      {/* 2. Chat Main Area */}
      <View style={[styles.mainBody, isDarkMode && { backgroundColor: colors.background }]}>
        <KeyboardAvoidingView
          style={[{ flex: 1 }, Platform.OS === 'android' && { paddingBottom: androidKeyboardPadding }]}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={keyboardVerticalOffset}
        >
          <ScrollView
            ref={scrollViewRef}
            style={{ flex: 1 }}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.mainScroll}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => {
              if (messages.length > 0) {
                scrollViewRef.current?.scrollToEnd({ animated: true });
              }
            }}
          >
            {messages.length === 0 ? (
              /* Hero Box khi chưa có tin nhắn */
              <View style={styles.heroBox}>
                <View style={styles.iconWrap}>
                  <AIBotIcon size={84} />
                </View>
                <Text style={[styles.heroTitle, isDarkMode && { color: colors.textPrimary }]}>
                  Mình sẵn sàng, chỉ chờ bạn thôi
                </Text>
                <Text style={[styles.heroSub, isDarkMode && { color: colors.textSecondary }]}>
                  Hỏi bất kỳ điều gì về sức khỏe, nhịp tim, giấc ngủ hoặc phát hiện té ngã của người thân.
                </Text>

                {/* Các thẻ gợi ý câu hỏi nhanh */}
                <View style={styles.promptList}>
                  {PROMPT_SUGGESTIONS.map((prompt, idx) => (
                    <TouchableOpacity
                      key={idx}
                      style={[styles.promptChip, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }]}
                      onPress={() => handleSend(prompt.text)}
                      activeOpacity={0.7}
                    >
                      <Ionicons
                        name={prompt.icon as any}
                        size={16}
                        color={isDarkMode ? '#38BDF8' : '#0284C7'}
                        style={{ marginRight: 8 }}
                      />
                      <Text style={[styles.promptText, isDarkMode && { color: colors.textPrimary }]}>
                        {prompt.text}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ) : (
              /* Danh sách tin nhắn chat */
              <View style={styles.chatList}>
                {messages.map((m) => (
                  <ChatMessageRow
                    key={m.id}
                    message={m}
                    isDarkMode={isDarkMode}
                    colors={colors}
                    onSpeak={handleSpeak}
                    isSpeaking={speakingMessageId === m.id}
                  />
                ))}

                {/* Typing indicator */}
                {isLoading && (
                  <View style={[styles.msgRow, styles.aiRow]}>
                    <View style={styles.aiAvatarSmall}>
                      <AIBotIcon size={24} />
                    </View>
                    <View
                      style={[
                        styles.bubble,
                        styles.aiBubble,
                        isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
                        { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 16 },
                      ]}
                    >
                      <ActivityIndicator size="small" color="#0284C7" style={{ marginRight: 8 }} />
                      <Text style={[styles.aiMsgText, { fontStyle: 'italic' }, isDarkMode && { color: colors.textMuted }]}>
                        AI đang suy nghĩ...
                      </Text>
                    </View>
                  </View>
                )}
              </View>
            )}
          </ScrollView>

          {/* Gợi ý lựa chọn nhanh (Hỏi lại để dò đúng nhu cầu người dùng) */}
          {quickSuggestions.length > 0 && !isRecording && (
            <View style={[styles.quickSuggestionsRow, isDarkMode && { borderTopColor: '#334155' }]}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.quickSuggestionsContent}
              >
                {quickSuggestions.map((sug, sIdx) => (
                  <TouchableOpacity
                    key={`quick-sug-${sIdx}`}
                    style={[
                      styles.quickSugChip,
                      isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
                    ]}
                    onPress={() => {
                      setQuickSuggestions([]);
                      handleSend(sug);
                    }}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="sparkles" size={13} color="#0284C7" style={{ marginRight: 6 }} />
                    <Text style={[styles.quickSugText, isDarkMode && { color: '#E2E8F0' }]}>
                      {sug}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          )}

          {/* 3. Floating Pill Input Bar */}
          <View style={styles.bottomBarWrap}>
            {/* Thanh thông báo trạng thái ghi âm */}
            {isRecording && (
              <View style={[styles.recordingBanner, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
                <View style={styles.recordingLeft}>
                  <View style={styles.recordingDot} />
                  <Text style={[styles.recordingText, isDarkMode && { color: '#F1F5F9' }]}>
                    Đang ghi âm: 00:{recordingDuration < 10 ? `0${recordingDuration}` : recordingDuration} / 00:25
                  </Text>
                </View>
                <View style={styles.recordingActions}>
                  <TouchableOpacity
                    style={styles.cancelRecBtn}
                    onPress={() => stopAndSendVoiceRecording(true)}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.cancelRecText}>Hủy</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.doneRecBtn}
                    onPress={() => stopAndSendVoiceRecording(false)}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="checkmark" size={15} color="#FFF" style={{ marginRight: 4 }} />
                    <Text style={styles.doneRecText}>Xong</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* Thanh thông báo nhận diện giọng nói */}
            {isTranscribing && (
              <View style={[styles.transcribingBanner, isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' }]}>
                <ActivityIndicator size="small" color="#0284C7" style={{ marginRight: 8 }} />
                <Text style={[styles.transcribingText, isDarkMode && { color: '#F1F5F9' }]}>
                  Đang nhận diện giọng nói tiếng Việt...
                </Text>
              </View>
            )}

            <View style={[styles.pillInput, isDarkMode && { backgroundColor: colors.card, borderColor: colors.border }]}>
              <TextInput
                style={[styles.textInput, { maxHeight: 80 }, isDarkMode && { color: colors.textPrimary }]}
                placeholder={
                  isRecording
                    ? 'Đang lắng nghe câu hỏi...'
                    : isTranscribing
                    ? 'Đang chuyển đổi giọng nói...'
                    : 'Hỏi SmartCare AI...'
                }
                placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                value={inputText}
                onChangeText={setInputText}
                multiline
                editable={!isRecording && !isTranscribing}
              />

              {inputText.trim() && !isRecording && !isTranscribing ? (
                <TouchableOpacity
                  style={[styles.sendBtn, isLoading && { opacity: 0.6 }]}
                  onPress={() => handleSend()}
                  disabled={isLoading}
                  activeOpacity={0.8}
                >
                  {isLoading ? (
                    <ActivityIndicator size="small" color="#FFF" />
                  ) : (
                    <Ionicons name="arrow-up" size={18} color="#FFF" />
                  )}
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  style={[
                    styles.micBtn,
                    isRecording && styles.micBtnRecording,
                    isDarkMode && { borderColor: colors.border, backgroundColor: colors.card },
                  ]}
                  onPress={startVoiceRecording}
                  disabled={isLoading || isTranscribing}
                  activeOpacity={0.7}
                  accessibilityLabel={isRecording ? 'Dừng ghi âm và gửi' : 'Nói câu hỏi'}
                >
                  {isTranscribing ? (
                    <ActivityIndicator size="small" color="#0284C7" />
                  ) : (
                    <Ionicons
                      name={isRecording ? 'stop' : 'mic-outline'}
                      size={20}
                      color={isRecording ? '#0284C7' : isDarkMode ? colors.textPrimary : '#0F172A'}
                    />
                  )}
                </TouchableOpacity>
              )}
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>

      {/* 4. Drawer Backdrop (Tối ưu hóa In-Tree, Không dùng Modal nặng) */}
      <Animated.View
        pointerEvents={isSidebarOpen ? 'auto' : 'none'}
        style={[
          styles.drawerBackdrop,
          {
            opacity: backdropAnim,
          },
        ]}
      >
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={closeSidebar} />
      </Animated.View>

      {/* 5. In-Tree Sliding Sidebar (Trượt 60fps Native Driver) */}
      <Animated.View
        pointerEvents={isSidebarOpen ? 'auto' : 'none'}
        style={[
          styles.sidebarContainer,
          isDarkMode && { backgroundColor: colors.background },
          { transform: [{ translateX: slideAnim }] },
        ]}
      >
        <SafeAreaView style={styles.sidebarSafeArea} edges={['top', 'bottom']}>
          <View style={[styles.sidebarHeader, isDarkMode && { borderBottomColor: colors.border }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <AIBotIcon size={28} />
              <Text style={[styles.sidebarBrandTitle, isDarkMode && { color: colors.textPrimary }]}>SmartCare AI</Text>
            </View>
            <TouchableOpacity onPress={closeSidebar} style={styles.iconBtn} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Ionicons name="close" size={24} color={isDarkMode ? colors.textPrimary : '#0F172A'} />
            </TouchableOpacity>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingBottom: 16 }}
            keyboardShouldPersistTaps="handled"
          >
            <TouchableOpacity
              style={[
                styles.newChatPill,
                isDarkMode && { backgroundColor: '#1E293B', borderColor: '#334155' },
              ]}
              onPress={handleNewChat}
              activeOpacity={0.8}
            >
              <Ionicons
                name="create-outline"
                size={19}
                color={isDarkMode ? '#60A5FA' : '#2563EB'}
                style={{ marginRight: 10 }}
              />
              <Text style={[styles.newChatPillText, isDarkMode && { color: colors.textPrimary }]}>
                Cuộc trò chuyện mới
              </Text>
            </TouchableOpacity>

            {isSearching ? (
              <View
                style={[
                  styles.searchBarBox,
                  isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                ]}
              >
                <Ionicons name="search-outline" size={18} color="#64748B" style={{ marginRight: 8 }} />
                <TextInput
                  style={[styles.searchBarInput, isDarkMode && { color: colors.textPrimary }]}
                  placeholder="Tìm kiếm cuộc trò chuyện..."
                  placeholderTextColor={isDarkMode ? '#64748B' : '#94A3B8'}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  autoFocus
                />
                <TouchableOpacity
                  onPress={() => {
                    setSearchQuery('');
                    setIsSearching(false);
                  }}
                  style={{ padding: 4 }}
                >
                  <Ionicons name="close-circle" size={18} color="#94A3B8" />
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                style={[
                  styles.searchRow,
                  isDarkMode && { backgroundColor: '#0F172A', borderColor: '#334155' },
                ]}
                onPress={() => setIsSearching(true)}
                activeOpacity={0.7}
              >
                <Ionicons name="search-outline" size={18} color="#94A3B8" style={{ marginRight: 10 }} />
                <Text style={[styles.searchRowText, isDarkMode && { color: '#94A3B8' }]} numberOfLines={1}>
                  Tìm kiếm trong các cuộc trò chuyện
                </Text>
              </TouchableOpacity>
            )}

            <Text style={[styles.sidebarGroupTitle, isDarkMode && { color: '#64748B' }]}>
              {isSearching && searchQuery.trim() ? `Kết quả tìm kiếm (${filteredChats.length})` : 'Gần đây'}
            </Text>

            {filteredChats.length === 0 ? (
              <View style={styles.emptySearchBox}>
                <Ionicons name="chatbubbles-outline" size={20} color="#94A3B8" />
                <Text style={[styles.emptySearchText, isDarkMode && { color: colors.textSecondary }]}>
                  {isSearching ? 'Không tìm thấy cuộc trò chuyện nào' : 'Chưa có cuộc trò chuyện nào'}
                </Text>
              </View>
            ) : (
              filteredChats.map((chat) => {
                const isActive = currentSessionId === chat.id;
                return (
                  <View
                    key={chat.id}
                    style={[
                      styles.sidebarItemRow,
                      isActive && {
                        backgroundColor: isDarkMode ? 'rgba(37, 99, 235, 0.16)' : '#EFF6FF',
                        borderColor: isDarkMode ? 'rgba(59, 130, 246, 0.4)' : '#BFDBFE',
                      },
                    ]}
                  >
                    <TouchableOpacity
                      style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' }}
                      onPress={() => handleOpenHistoryChat(chat)}
                      activeOpacity={0.7}
                    >
                      <Ionicons
                        name="chatbubble-ellipses-outline"
                        size={16}
                        color={isActive ? (isDarkMode ? '#60A5FA' : '#2563EB') : (isDarkMode ? '#64748B' : '#94A3B8')}
                        style={{ marginRight: 10 }}
                      />
                      <Text
                        style={[
                          styles.sidebarItemText,
                          isDarkMode && { color: '#CBD5E1' },
                          isActive && { fontWeight: '700', color: isDarkMode ? '#FFFFFF' : '#1D4ED8' },
                        ]}
                        numberOfLines={1}
                      >
                        {chat.title}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => handleDeleteHistoryChat(chat.id, chat.title)}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                      style={styles.sidebarDeleteBtn}
                      accessibilityLabel="Xoá cuộc trò chuyện"
                    >
                      <Ionicons name="trash-outline" size={16} color={isDarkMode ? '#64748B' : '#94A3B8'} />
                    </TouchableOpacity>
                  </View>
                );
              })
            )}
          </ScrollView>

          <View style={[styles.sidebarFooter, isDarkMode && { borderTopColor: colors.border }]}>
            <TouchableOpacity
              style={styles.userProfileRow}
              onPress={() => {
                closeSidebar();
                navigation.navigate('Profile');
              }}
              activeOpacity={0.7}
            >
              <View style={[styles.userAvatarCircle, isDarkMode && { backgroundColor: '#1E293B' }]}>
                {userAvatarUri && !avatarError ? (
                  <Image
                    source={{ uri: userAvatarUri }}
                    style={styles.userAvatarImg}
                    resizeMode="cover"
                    onError={() => setAvatarError(true)}
                  />
                ) : (
                  <Ionicons name="person" size={18} color={isDarkMode ? '#60A5FA' : '#2563EB'} />
                )}
              </View>
              <View style={{ flex: 1, minWidth: 0, marginLeft: 10 }}>
                <Text style={[styles.userNameText, isDarkMode && { color: colors.textPrimary }]} numberOfLines={1}>
                  {displayName}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Animated.View>

      <Modal
        visible={Boolean(deleteConfirmChat)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          if (!isDeletingChat) setDeleteConfirmChat(null);
        }}
      >
        {deleteConfirmChat && (
          <View style={styles.deleteDialogOverlay}>
            <TouchableOpacity
              style={StyleSheet.absoluteFill}
              activeOpacity={1}
              onPress={() => {
                if (!isDeletingChat) setDeleteConfirmChat(null);
              }}
            />
            <View
              style={[
                styles.deleteDialogCard,
                isDarkMode && { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <View
                style={[
                  styles.deleteDialogIconWrap,
                  isDarkMode && { backgroundColor: 'rgba(239, 68, 68, 0.16)' },
                ]}
              >
                <Ionicons name="trash-outline" size={24} color="#EF4444" />
              </View>
              <Text style={[styles.deleteDialogTitle, isDarkMode && { color: colors.textPrimary }]}>
                Xóa cuộc trò chuyện
              </Text>
              <Text style={[styles.deleteDialogMessage, isDarkMode && { color: colors.textSecondary }]}>
                Bạn có chắc chắn muốn xóa{' '}
                <Text style={{ fontWeight: '700', color: isDarkMode ? colors.textPrimary : '#0F172A' }}>
                  "{deleteConfirmChat.title}"
                </Text>
                ?
              </Text>
              <Text style={[styles.deleteDialogSub, isDarkMode && { color: colors.textSecondary }]}>
                Lịch sử tin nhắn trong cuộc trò chuyện này sẽ bị xóa vĩnh viễn.
              </Text>

              <View style={styles.deleteDialogActions}>
                <TouchableOpacity
                  style={[
                    styles.deleteDialogCancelBtn,
                    isDarkMode && { backgroundColor: '#1E293B', borderColor: colors.border },
                  ]}
                  onPress={() => setDeleteConfirmChat(null)}
                  disabled={isDeletingChat}
                  activeOpacity={0.75}
                >
                  <Text style={[styles.deleteDialogCancelText, isDarkMode && { color: colors.textPrimary }]}>
                    Hủy
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.deleteDialogConfirmBtn, isDeletingChat && { opacity: 0.7 }]}
                  onPress={confirmDeleteHistoryChat}
                  disabled={isDeletingChat}
                  activeOpacity={0.8}
                >
                  {isDeletingChat ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.deleteDialogConfirmText}>Xóa</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </View>
        )}
      </Modal>
    </SafeAreaView>
  );
}

// ----------------------------------------------------------------------------
// Stylesheet Tối Ưu Hóa
// ----------------------------------------------------------------------------
const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    height: 52,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  mainBody: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modelBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F1F5F9',
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  modelDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#10B981',
    marginRight: 7,
  },
  modelText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0F172A',
  },
  mainScroll: {
    flexGrow: 1,
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 16,
  },
  heroBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 20,
  },
  iconWrap: {
    marginBottom: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: '#0F172A',
    textAlign: 'center',
    letterSpacing: -0.5,
  },
  heroSub: {
    fontSize: 13,
    color: '#64748B',
    textAlign: 'center',
    marginTop: 8,
    lineHeight: 20,
    maxWidth: 320,
  },
  promptList: {
    width: '100%',
    marginTop: 28,
    gap: 10,
  },
  promptChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 2,
  },
  promptText: {
    fontSize: 13,
    color: '#1E293B',
    fontWeight: '600',
    flex: 1,
  },
  chatList: {
    gap: 14,
  },
  msgRow: {
    flexDirection: 'row',
    marginVertical: 4,
  },
  userRow: {
    justifyContent: 'flex-end',
  },
  aiRow: {
    justifyContent: 'flex-start',
    alignItems: 'flex-start',
  },
  aiAvatarSmall: {
    marginRight: 8,
    marginTop: 4,
  },
  bubble: {
    maxWidth: '82%',
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  userBubble: {
    backgroundColor: '#0284C7',
    borderTopRightRadius: 4,
  },
  aiBubble: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 4,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 2,
  },
  errorBubble: {
    backgroundColor: '#FFFFFF',
    borderColor: '#E2E8F0',
  },
  msgText: {
    fontSize: 14,
    lineHeight: 22,
  },
  userMsgText: {
    color: '#FFFFFF',
  },
  aiMsgText: {
    color: '#0F172A',
  },
  timeText: {
    fontSize: 10,
  },
  userTimeText: {
    color: 'rgba(255, 255, 255, 0.7)',
  },
  aiTimeText: {
    color: '#94A3B8',
  },
  bubbleFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    gap: 8,
  },
  speakBtn: {
    padding: 3,
    borderRadius: 8,
  },
  quickSuggestionsRow: {
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
  },
  quickSuggestionsContent: {
    paddingHorizontal: 16,
    gap: 8,
  },
  quickSugChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0F9FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  quickSugText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#0369A1',
  },
  bottomBarWrap: {
    paddingHorizontal: 16,
    paddingBottom: Platform.OS === 'ios' ? 16 : 14,
    paddingTop: 8,
  },
  recordingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F0F9FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 8,
  },
  recordingLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  recordingDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#0284C7',
  },
  recordingText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0369A1',
  },
  recordingActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cancelRecBtn: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: '#E2E8F0',
  },
  cancelRecText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
  },
  doneRecBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#0284C7',
  },
  doneRecText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  transcribingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F0F9FF',
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 8,
  },
  transcribingText: {
    fontSize: 13,
    fontWeight: '500',
    color: '#0369A1',
  },
  pillInput: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 30,
    paddingLeft: 16,
    paddingRight: 6,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
    elevation: 5,
  },
  textInput: {
    flex: 1,
    fontSize: 15,
    color: '#0F172A',
    paddingHorizontal: 4,
    paddingVertical: 6,
  },
  micBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1.5,
    borderColor: '#0F172A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  micBtnRecording: {
    borderColor: '#0284C7',
    backgroundColor: '#E0F2FE',
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#0284C7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  drawerBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    zIndex: 90,
  },
  sidebarContainer: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: '82%',
    maxWidth: 320,
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOffset: { width: 4, height: 0 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 20,
    zIndex: 100,
  },
  sidebarSafeArea: {
    flex: 1,
    paddingHorizontal: 16,
  },
  sidebarHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  sidebarBrandTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
    marginLeft: 8,
  },
  newChatPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: 12,
    minHeight: 44,
    paddingHorizontal: 14,
    marginTop: 14,
    marginBottom: 8,
  },
  newChatPillText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1D4ED8',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    minHeight: 44,
    paddingHorizontal: 14,
  },
  searchRowText: {
    flex: 1,
    fontSize: 13.5,
    color: '#64748B',
    fontWeight: '500',
  },
  searchBarBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    minHeight: 44,
    paddingHorizontal: 14,
  },
  searchBarInput: {
    flex: 1,
    fontSize: 13.5,
    color: '#0F172A',
    padding: 0,
  },
  emptySearchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 12,
    gap: 8,
  },
  emptySearchText: {
    fontSize: 13,
    color: '#94A3B8',
  },
  sidebarGroupTitle: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    color: '#94A3B8',
    marginTop: 18,
    marginBottom: 8,
    paddingHorizontal: 6,
    textTransform: 'uppercase',
  },
  sidebarItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingVertical: 6,
    paddingLeft: 12,
    paddingRight: 4,
    marginBottom: 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  sidebarItemText: {
    fontSize: 13.5,
    color: '#334155',
    fontWeight: '500',
    flex: 1,
  },
  sidebarDeleteBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 4,
  },
  sidebarFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E2E8F0',
    paddingTop: 12,
    paddingBottom: 10,
  },
  userProfileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
  },
  userAvatarCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#EFF6FF',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  userAvatarImg: {
    width: '100%',
    height: '100%',
  },
  userNameText: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#0F172A',
  },
  deleteDialogOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 50,
    elevation: 30,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  deleteDialogCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 12,
  },
  deleteDialogIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  deleteDialogTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 8,
    textAlign: 'center',
  },
  deleteDialogMessage: {
    fontSize: 14,
    lineHeight: 20,
    color: '#475569',
    textAlign: 'center',
    marginBottom: 6,
  },
  deleteDialogSub: {
    fontSize: 12.5,
    lineHeight: 18,
    color: '#94A3B8',
    textAlign: 'center',
    marginBottom: 18,
  },
  deleteDialogActions: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
  },
  deleteDialogCancelBtn: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteDialogCancelText: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#334155',
  },
  deleteDialogConfirmBtn: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteDialogConfirmText: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
