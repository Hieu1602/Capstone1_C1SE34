// AppNavigator.tsx
// React Navigation – 5 Tabs chuẩn phong cách Imou / SmartCare AI & Stack Screens

import React from 'react';
import { View, StyleSheet, Platform, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';

import { Colors } from '../theme/colors';
import AIBotIcon from '../components/AIBotIcon';
import { useAuthStore, useVitalStore } from '../store/useVitalStore';

// Auth screens
import WelcomeScreen from '../features/auth/screens/WelcomeScreen';
import LoginScreen from '../features/auth/screens/LoginScreen';
import RegisterScreen from '../features/auth/screens/RegisterScreen';
import ForgotPasswordScreen from '../features/auth/screens/ForgotPasswordScreen';

// 5 Main Tab screens
import HomeScreen from '../features/home/screens/HomeScreen';
import DevicesScreen from '../features/devices/screens/DevicesScreen';
import AIAssistantScreen from '../features/ai-assistant/screens/AIAssistantScreen';
import AlertsListScreen from '../features/alerts/screens/AlertsListScreen';
import EmergencySOSScreen from '../features/alerts/screens/EmergencySOSScreen';
import ProfileScreen from '../features/auth/screens/ProfileScreen';

// Sub / Detail screens
import CameraDetailScreen from '../features/livestream/screens/CameraDetailScreen';
import MultiViewScreen from '../features/livestream/screens/MultiViewScreen';
import HouseDetailScreen from '../features/house/screens/HouseDetailScreen';
import HouseInviteScreen from '../features/house/screens/HouseInviteScreen';
import AIModelDetailScreen from '../features/ai-assistant/screens/AIModelDetailScreen';
import AlgoConfigScreen from '../features/devices/screens/AlgoConfigScreen';
import MedicalReportScreen from '../features/history/MedicalReportScreen';
import IncidentDetailScreen from '../features/alerts/screens/IncidentDetailScreen';
import AddDeviceScreen from '../features/devices/screens/AddDeviceScreen';
import CreateGroupScreen from '../features/devices/screens/CreateGroupScreen';
import SmartbandDetailScreen from '../features/devices/screens/SmartbandDetailScreen';
import HealthDetailScreen from '../features/health/screens/HealthDetailScreen';
import SettingsScreen from '../features/auth/screens/SettingsScreen';
import AppInfoScreen from '../features/home/screens/AppInfoScreen';
import MedicationReminderScreen from '../features/medications/screens/MedicationReminderScreen';
import PatientsListScreen from '../features/health/screens/PatientsListScreen';
import PatientMedicalRecordScreen from '../features/health/screens/PatientMedicalRecordScreen';
import DoctorTabNavigator from './DoctorTabNavigator';
import DoctorPatientDetailScreen from '../features/doctor/screens/DoctorPatientDetailScreen';
import DoctorAnalyticsReportScreen from '../features/doctor/screens/DoctorAnalyticsReportScreen';
import { useTheme } from '../store/useThemeStore';
import { useAlertStore } from '../store/useAlertStore';
import { usePatientStore } from '../store/usePatientStore';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

// ---- 5-Tab Navigator (Trang chủ, Thiết bị, Bot AI, Cảnh báo, Tôi) ----
function MainTabNavigator() {
  const insets = useSafeAreaInsets();
  const { isDarkMode, colors } = useTheme();
  const incidents = useAlertStore((state) => state.incidents);
  const todayReminders = usePatientStore((state) => state.todayReminders);

  const unreadIncidentsCount = (incidents || []).filter((item) => !item.is_acknowledged).length;
  const pendingMedCount = (todayReminders?.medications || []).filter((m) => !m.taken).length;
  const unreadCount = unreadIncidentsCount + pendingMedCount;

  return (
    <Tab.Navigator
      initialRouteName="Home"
      backBehavior="history"
      screenListeners={({ navigation, route }) => ({
        tabPress: () => {
          // Khi người dùng bấm trực tiếp vào tab ở thanh Bottom Navigation, xóa param `from` cũ (nếu có)
          if ((route.params as any)?.from) {
            navigation.setParams({ from: undefined });
          }
        },
      })}
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarShowLabel: false, // Thiết kế hiện đại tinh gọn như ảnh mẫu
        tabBarHideOnKeyboard: true,
        tabBarStyle: [
          styles.tabBar,
          {
            backgroundColor: colors.card,
            borderTopColor: colors.border,
            height: (Platform.OS === 'ios' ? 56 : 58) + Math.max(insets.bottom, Platform.OS === 'ios' ? 24 : 10),
            paddingBottom: Math.max(insets.bottom, Platform.OS === 'ios' ? 24 : 10),
          },
        ],
        tabBarActiveTintColor: Colors.primary,
        tabBarInactiveTintColor: isDarkMode ? '#64748B' : '#94A3B8',
        tabBarIcon: ({ focused, color, size }) => {
          // Tab giữa: Robot AI Bot
          if (route.name === 'AIAssistant') {
            return <AIBotIcon size={46} focused={focused} />;
          }

          let iconName: any = 'ellipse';
          if (route.name === 'Home') {
            iconName = focused ? 'home' : 'home-outline';
          } else if (route.name === 'Devices') {
            iconName = focused ? 'grid' : 'grid-outline';
          } else if (route.name === 'Alerts') {
            iconName = focused ? 'notifications' : 'notifications-outline';
          } else if (route.name === 'Profile') {
            iconName = focused ? 'person' : 'person-outline';
          }

          const iconSize = route.name === 'Alerts' ? 24 : 26;

          return (
            <View style={styles.iconContainer}>
              <Ionicons
                name={iconName}
                size={iconSize}
                color={focused ? Colors.primary : (isDarkMode ? '#64748B' : '#94A3B8')}
              />
              {/* Chấm tròn đỏ cho thông báo mới */}
              {route.name === 'Alerts' && unreadCount > 0 && (
                <View style={[styles.tabBadgeDot, { borderColor: colors.card }]} />
              )}
            </View>
          );
        },
      })}
    >
      <Tab.Screen name="Home" component={HomeScreen} />
      <Tab.Screen name="Devices" component={DevicesScreen} />
      <Tab.Screen name="AIAssistant" component={AIAssistantScreen} />
      <Tab.Screen name="Alerts" component={AlertsListScreen} />
      <Tab.Screen name="Profile" component={ProfileScreen} />
    </Tab.Navigator>
  );
}

// ---- Root Stack Navigator ----
export default function AppNavigator() {
  const { accessToken, viewRole, isHydrated } = useAuthStore();
  const isAuthenticated = Boolean(accessToken);
  const { isDarkMode, colors } = useTheme();

  const [ready, setReady] = React.useState(Boolean(isHydrated));

  // Đánh dấu điều hướng sẵn sàng ngay khi state khôi phục xong hoặc sau tối đa 300ms để tránh kẹt màn hình chờ.
  React.useEffect(() => {
    if (isHydrated) {
      setReady(true);
    } else {
      const timer = setTimeout(() => setReady(true), 300);
      return () => clearTimeout(timer);
    }
  }, [isHydrated]);

  // Chỉ chặn render tối đa 300ms nếu chưa nạp xong Session từ AsyncStorage
  if (!ready && !isHydrated) {
    return (
      <View
        style={{
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
          backgroundColor: isDarkMode ? '#0F172A' : '#FFFFFF',
        }}
      >
        <ActivityIndicator size="large" color="#0284C7" />
      </View>
    );
  }

  return (
    <NavigationContainer
      theme={{
        dark: isDarkMode,
        colors: {
          primary: colors.primary,
          background: colors.background,
          card: colors.card,
          text: colors.textPrimary,
          border: colors.border,
          notification: '#EF4444',
        },
      }}
    >
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
          animation: 'slide_from_right',
        }}
      >
        {!isAuthenticated ? (
          // Auth Stack
          <>
            <Stack.Screen name="Welcome" component={WelcomeScreen} />
            <Stack.Screen name="Login" component={LoginScreen} />
            <Stack.Screen name="Register" component={RegisterScreen} />
            <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
          </>
        ) : (
          // Main App Stack
          <>
            {viewRole === 'DOCTOR' ? (
              <Stack.Screen name="DoctorMain" component={DoctorTabNavigator} />
            ) : (
              <Stack.Screen name="Main" component={MainTabNavigator} />
            )}
            <Stack.Screen name="DoctorTabNavigator" component={DoctorTabNavigator} />
            <Stack.Screen name="DoctorPatientDetail" component={DoctorPatientDetailScreen} />
            <Stack.Screen name="DoctorAnalytics" component={DoctorAnalyticsReportScreen} />
            <Stack.Screen name="MedicationReminder" component={MedicationReminderScreen} />
            <Stack.Screen name="PatientsList" component={PatientsListScreen} />
            <Stack.Screen name="PatientMedicalRecord" component={PatientMedicalRecordScreen} />
            <Stack.Screen name="CameraDetail" component={CameraDetailScreen} />
            <Stack.Screen name="MultiView" component={MultiViewScreen} />
            <Stack.Screen name="HouseDetail" component={HouseDetailScreen} />
            <Stack.Screen name="HouseInvite" component={HouseInviteScreen} />
            <Stack.Screen name="AIModelDetail" component={AIModelDetailScreen} />
            <Stack.Screen name="AlgoConfig" component={AlgoConfigScreen} />
            <Stack.Screen name="MedicalReport" component={MedicalReportScreen} />
            <Stack.Screen name="AddDevice" component={AddDeviceScreen} />
            <Stack.Screen name="CreateGroup" component={CreateGroupScreen} />
            <Stack.Screen name="SmartbandDetail" component={SmartbandDetailScreen} />
            <Stack.Screen name="HealthDetail" component={HealthDetailScreen} />
            <Stack.Screen name="Settings" component={SettingsScreen} />
            <Stack.Screen name="AppInfo" component={AppInfoScreen} />
            <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
            <Stack.Screen
              name="EmergencySOS"
              component={EmergencySOSScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="IncidentDetail"
              component={IncidentDetailScreen}
              options={{
                presentation: 'modal',
                headerShown: false,
              }}
            />
            <Stack.Screen
              name="IncidentDetailScreen"
              component={IncidentDetailScreen}
              options={{
                presentation: 'modal',
                headerShown: false,
              }}
            />
            <Stack.Screen
              name="EventDetail"
              component={IncidentDetailScreen}
              options={{
                presentation: 'modal',
                headerShown: false,
              }}
            />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  tabBar: {
    backgroundColor: '#FFFFFF',
    borderTopColor: '#E2E8F0',
    borderTopWidth: 1,
    paddingTop: 8,
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
  },
  iconContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  tabBadgeDot: {
    position: 'absolute',
    top: -1,
    right: -3,
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#EF4444',
    borderWidth: 1,
    borderColor: '#FFFFFF',
  },
});
