import { useState, useEffect, useRef } from 'react';
import mqtt from 'mqtt'; // Import MQTT
import WaterQuality from './components/WaterQuality';
import UsageChart from './components/UsageChart';
import AIAssistant from './components/AIAssistant';
import PipeMap from './components/PipeMap';
import Settings from './components/Settings'; // Import Settings
import FlowMonitor from './components/FlowMonitor'; // Import FlowMonitor
import Toast from './components/Toast'; // Import Toast
import { DEFAULT_LEAKAGE_POINTS, DEFAULT_PIPES, DEFAULT_MQTT } from './constants'; // Import Constants

function App() {
  const [activeView, setActiveView] = useState('dashboard');

  // Lifted state for pipes
  const [pipes, setPipes] = useState(() => {
    const savedPipes = localStorage.getItem('water-app-pipes');
    if (savedPipes) return JSON.parse(savedPipes);
    return DEFAULT_PIPES;
  });

  // State for Leakage Points (simulated or real)
  // We lift this up so MQTT can update it
  const [leakagePoints, setLeakagePoints] = useState(DEFAULT_LEAKAGE_POINTS);

  // State for Real-time Water Quality Metrics
  const [realTimeMetrics, setRealTimeMetrics] = useState({ flow1: 0, flow2: 0, leak: 0, tds: 0 });
  const [waterQualityMetrics, setWaterQualityMetrics] = useState({
    ph: 0,
    turbidity: 0
  });

  // MQTT Connection Status
  const [mqttStatus, setMqttStatus] = useState('connecting');

  // Notifications & Dark Mode State
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [notifications, setNotifications] = useState([]);
  const [darkMode, setDarkMode] = useState(true);

  const lastLeakNotificationRef = useRef(0);
  const clientRef = useRef(null);

  // Persistence for pipes
  useEffect(() => {
    localStorage.setItem('water-app-pipes', JSON.stringify(pipes));
  }, [pipes]);

  // State for Leak Threshold
  const [leakThreshold, setLeakThreshold] = useState(() => {
    return parseFloat(localStorage.getItem('leak-threshold')) || 0.1;
  });

  // Persistence for leak threshold
  useEffect(() => {
    localStorage.setItem('leak-threshold', leakThreshold);
  }, [leakThreshold]);

  // MQTT Connection Effect
  useEffect(() => {
    const brokerUrl = localStorage.getItem('mqtt-broker') || DEFAULT_MQTT.BROKER;
    const topic = localStorage.getItem('mqtt-topic') || DEFAULT_MQTT.TOPIC;
    const pipesTopic = `${topic}/pipes`;

    const isSecure = window.location.protocol === 'https:';
    let processedBrokerUrl = brokerUrl ? brokerUrl.trim() : '';

    // Fix missing or incorrect protocols
    if (!processedBrokerUrl.includes('://')) {
      processedBrokerUrl = 'ws://' + processedBrokerUrl;
    } else if (processedBrokerUrl.startsWith('mqtt://') || processedBrokerUrl.startsWith('tcp://')) {
      processedBrokerUrl = processedBrokerUrl.replace(/^(mqtt|tcp):\/\//, 'ws://');
    } else if (processedBrokerUrl.startsWith('http://')) {
      processedBrokerUrl = processedBrokerUrl.replace('http://', 'ws://');
    } else if (processedBrokerUrl.startsWith('https://')) {
      processedBrokerUrl = processedBrokerUrl.replace('https://', 'wss://');
    }

    // Automatically upgrade to wss if page is HTTPS
    if (isSecure && processedBrokerUrl.startsWith('ws://')) {
      processedBrokerUrl = processedBrokerUrl.replace('ws://', 'wss://');
    }

    try {
      // Validate url synchronously so it can be caught
      new URL(processedBrokerUrl);

      console.log(`Connecting to MQTT Broker: ${processedBrokerUrl} (Secure: ${isSecure})`);
      setMqttStatus('connecting');

      // Connect with WebSocket options
      const client = mqtt.connect(processedBrokerUrl, {
        connectTimeout: 4000,
        protocol: isSecure ? 'wss' : 'ws',
        reconnectPeriod: 5000,
      });
      clientRef.current = client;

      client.on('connect', () => {
        console.log('Successfully connected to MQTT Broker at', processedBrokerUrl);
        setMqttStatus('connected');

        // Subscribe to Topics
        client.subscribe(topic, (err) => {
          if (!err) console.log(`Subscribed to topic: ${topic}`);
        });
        client.subscribe('water/data');
        client.subscribe(pipesTopic, (err) => {
          if (!err) console.log(`Subscribed to pipes sync topic: ${pipesTopic}`);
        });
      });

      client.on('error', (err) => {
        console.error('MQTT Connection Error:', err);
        setMqttStatus('error');
      });

      client.on('close', () => {
        console.log('MQTT Connection Closed');
        setMqttStatus('disconnected');
      });

      client.on('reconnect', () => {
        console.log('MQTT Reconnecting...');
        setMqttStatus('connecting');
      });

      client.on('message', (receivedTopic, message) => {
        const msgString = message.toString();
        // console.log(`Received message on topic [${receivedTopic}]`);

        // Handle Pipe Sync
        if (receivedTopic === pipesTopic) {
          try {
            const receivedPipes = JSON.parse(msgString);
            setPipes(currentPipes => {
              // Simple check to avoid loops/unnecessary updates
              if (JSON.stringify(currentPipes) !== JSON.stringify(receivedPipes)) {
                console.log('Syncing pipes from MQTT');
                return receivedPipes;
              }
              return currentPipes;
            });
          } catch (e) {
            console.error('Failed to parse pipes sync message', e);
          }
          return;
        }

        if (receivedTopic === topic || receivedTopic === 'water/data') {
          try {
            const payload = JSON.parse(msgString);
            // console.log('Parsed MQTT Payload:', payload);

            // Expecting payload: { id, lat, lng, severity, flowRate, location }
            // Update leakage points if valid data
            if (payload.lat && payload.lng) {
              setLeakagePoints(prevLeaks => {
                // Avoid duplicates or update existing
                const exists = prevLeaks.find(l => l.id === payload.id);
                if (exists) {
                  return prevLeaks.map(l => l.id === payload.id ? { ...l, ...payload } : l);
                }
                return [...prevLeaks, { ...payload, id: payload.id || Date.now() }];
              });
            }

            // Handle TDS Data (expecting { tds_ppm: number })
            if (payload.tds_ppm !== undefined) {
              setRealTimeMetrics(prev => ({ ...prev, tds: payload.tds_ppm }));
            }

            // Handle PH Data
            if (payload.ph !== undefined) {
              setWaterQualityMetrics(prev => ({ ...prev, ph: payload.ph }));
            }

            // Handle Turbidity Data
            if (payload.turbidity !== undefined) {
              setWaterQualityMetrics(prev => ({ ...prev, turbidity: payload.turbidity }));
            }

            // Handle Dual Flow Sensor Data (Hardware Keys)
            if (payload.inlet_lpm !== undefined) {
              setRealTimeMetrics(prev => ({ ...prev, flow1: payload.inlet_lpm }));
            }
            if (payload.outlet_lpm !== undefined) {
              setRealTimeMetrics(prev => ({ ...prev, flow2: payload.outlet_lpm }));
            }
            if (payload.leak_lpm !== undefined) {
              setRealTimeMetrics(prev => ({ ...prev, leak: payload.leak_lpm }));

              // Trigger notification if leak is detected (> threshold) 
              // and it's been at least 1 minute since the last notification
              if (notificationsEnabled && payload.leak_lpm > leakThreshold) {
                const now = Date.now();
                if (now - lastLeakNotificationRef.current > 60000) {
                  const id = now;
                  setNotifications(prev => [...prev, {
                    id,
                    title: 'Leak Detected!',
                    message: `Leak of ${payload.leak_lpm} LPM detected (Threshold: ${leakThreshold})`,
                    type: 'danger'
                  }]);
                  lastLeakNotificationRef.current = now;
                }
              }
            }

          } catch (error) {
            console.error('Failed to parse MQTT message:', error);
          }
        }
      });
    } catch (err) {
      console.error('MQTT setup error:', err);
      setMqttStatus('error');
    }

    return () => {
      if (clientRef.current) {
        clientRef.current.end();
      }
    };
  }, [DEFAULT_MQTT.BROKER, DEFAULT_MQTT.TOPIC, leakThreshold, notificationsEnabled]);

  // Effect to Publish Pipe Changes to MQTT
  useEffect(() => {
    if (clientRef.current && clientRef.current.connected) {
      const topic = localStorage.getItem('mqtt-topic') || DEFAULT_MQTT.TOPIC;
      const pipesTopic = `${topic}/pipes`;
      // Check if we need to publish (simple de-bounce or check could be added here if needed)
      // For now, any state change triggers a publish, but the receiver checks for equality.
      // We use retain: true so new devices get the map immediately.
      clientRef.current.publish(pipesTopic, JSON.stringify(pipes), { retain: true });
    }
  }, [pipes]);

  // Function to clear MQTT overrides (useful for troubleshooting)
  const resetMqttConfig = () => {
    localStorage.removeItem('mqtt-broker');
    localStorage.removeItem('mqtt-topic');
    window.location.reload();
  };

  return (
    <div className={`app-container ${darkMode ? 'dark-mode' : ''}`}>
      {/* Sidebar Navigation */}
      <aside className="sidebar">
        <div className="sidebar-logo">
          <img src="icon-192.png" alt="Logo" style={{ width: '32px', height: '32px', marginRight: '10px' }} />
          <span>AquaSense</span>
        </div>

        <div className="connection-status">
          <div className={`status-dot ${mqttStatus}`}></div>
          <span className="status-text">
            {mqttStatus.charAt(0).toUpperCase() + mqttStatus.slice(1)}
          </span>
        </div>

        <ul className="nav-menu">
          <li
            className={`nav-item ${activeView === 'dashboard' ? 'active' : ''} `}
            onClick={() => setActiveView('dashboard')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="7" height="7" />
              <rect x="14" y="3" width="7" height="7" />
              <rect x="14" y="14" width="7" height="7" />
              <rect x="3" y="14" width="7" height="7" />
            </svg>
            Dashboard
          </li>

          <li
            className={`nav-item ${activeView === 'map' ? 'active' : ''} `}
            onClick={() => setActiveView('map')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon>
              <line x1="8" y1="2" x2="8" y2="18"></line>
              <line x1="16" y1="6" x2="16" y2="22"></line>
            </svg>
            Pipe Map
          </li>

          <li
            className={`nav-item ${activeView === 'analytics' ? 'active' : ''} `}
            onClick={() => setActiveView('analytics')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="12" y1="20" x2="12" y2="10" />
              <line x1="18" y1="20" x2="18" y2="4" />
              <line x1="6" y1="20" x2="6" y2="16" />
            </svg>
            Analytics
          </li>

          <li
            className={`nav-item ${activeView === 'flow-monitor' ? 'active' : ''} `}
            onClick={() => setActiveView('flow-monitor')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 2v20M2 12h20M7 7l10 10M7 17L17 7" />
            </svg>
            Flow Monitor
          </li>

          <li
            className={`nav-item ${activeView === 'ai' ? 'active' : ''} `}
            onClick={() => setActiveView('ai')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            AI Assistant
          </li>

          <li
            className={`nav-item ${activeView === 'settings' ? 'active' : ''} `}
            onClick={() => setActiveView('settings')}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3" />
              <path d="M12 1v6m0 6v6m8.66-13.66l-4.24 4.24m-4.24 4.24l-4.24 4.24M23 12h-6m-6 0H1m18.66 8.66l-4.24-4.24m-4.24-4.24l-4.24-4.24" />
            </svg>
            Settings
          </li>
        </ul>
      </aside>

      {/* Main Content */}
      <main className="main-content">
        {activeView === 'dashboard' && (
          <>
            <div className="page-header">
              <h1 className="page-title">Water Dashboard v1.2</h1>
              <p className="page-subtitle">Real-time monitoring and analysis</p>
            </div>

            <WaterQuality realTimeData={realTimeMetrics} waterQualityMetrics={waterQualityMetrics} leakThreshold={leakThreshold} />

            <div className="content-grid" style={{ marginTop: '2rem' }}>
              <UsageChart />
              <AIAssistant compact realTimeData={realTimeMetrics} waterQuality={waterQualityMetrics} leakThreshold={leakThreshold} />
            </div>
          </>
        )}

        {activeView === 'map' && (
          <>
            <div className="page-header">
              <h1 className="page-title">Infrastructure Map</h1>
              <p className="page-subtitle">Pipeline network and leakage detection</p>
            </div>
            <PipeMap
              pipes={pipes}
              setPipes={setPipes}
              leakagePoints={leakagePoints}
              clearLeakagePoints={() => setLeakagePoints([])}
            />
          </>
        )}

        {activeView === 'analytics' && (
          <>
            <div className="page-header">
              <h1 className="page-title">Usage Analytics</h1>
              <p className="page-subtitle">Historical patterns and trends</p>
            </div>

            <UsageChart fullView />

            <div style={{ marginTop: '3rem' }}>
              <h2 className="chart-title" style={{ marginBottom: '1.5rem' }}>Water Quality Analysis</h2>
              <WaterQuality detailed realTimeData={realTimeMetrics} waterQualityMetrics={waterQualityMetrics} leakThreshold={leakThreshold} />
            </div>
          </>
        )}

        {activeView === 'flow-monitor' && (
          <>
            <div className="page-header">
              <h1 className="page-title">Flow & Leakage Monitor</h1>
              <p className="page-subtitle">Real-time dual sensor & leakage tracking</p>
            </div>

            <FlowMonitor realTimeData={realTimeMetrics} leakThreshold={leakThreshold} />
          </>
        )}

        {activeView === 'ai' && (
          <>
            <div className="page-header">
              <h1 className="page-title">AI Water Assistant</h1>
              <p className="page-subtitle">Ask questions about your water system</p>
            </div>

            <AIAssistant fullView realTimeData={realTimeMetrics} waterQuality={waterQualityMetrics} leakThreshold={leakThreshold} />
          </>
        )}

        {activeView === 'settings' && (
          <Settings
            setPipes={setPipes}
            leakThreshold={leakThreshold}
            setLeakThreshold={setLeakThreshold}
            notifications={notificationsEnabled}
            setNotifications={setNotificationsEnabled}
            darkMode={darkMode}
            setDarkMode={setDarkMode}
            testNotification={() => setNotifications(prev => [...prev, {
              id: Date.now(),
              title: 'Leak Detected!',
              message: 'hi leak detected',
              type: 'danger'
            }])}
          />
        )}
      </main>

      {/* Notifications Container */}
      <div className="toast-container">
        {notifications.map(toast => (
          <Toast
            key={toast.id}
            title={toast.title}
            message={toast.message}
            type={toast.type}
            onClose={() => setNotifications(prev => prev.filter(n => n.id !== toast.id))}
          />
        ))}
      </div>
    </div>
  );
}

export default App;
