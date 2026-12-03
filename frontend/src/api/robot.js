// Auto-trading robot API (backend routes/robotRoutes.js).
import axios from "axios";
import { API_URL } from "../config/api";

const base = `${API_URL}/api/robot`;
const data = (p) => p.then((r) => r.data);

export const fetchRobotCatalog = (headers) => data(axios.get(`${base}/catalog`, { headers }));
export const fetchRobotAccounts = (headers) => data(axios.get(`${base}/accounts`, { headers }));
export const connectRobotAccount = (headers, body) => data(axios.post(`${base}/accounts`, body, { headers }));
export const saveRobotSettings = (headers, id, body) => data(axios.put(`${base}/accounts/${id}/settings`, body, { headers }));
export const startRobot = (headers, id, confirmLive) => data(axios.post(`${base}/accounts/${id}/start`, { confirmLive }, { headers }));
export const stopRobot = (headers, id) => data(axios.post(`${base}/accounts/${id}/stop`, {}, { headers }));
export const runRobotNow = (headers, id) => data(axios.post(`${base}/accounts/${id}/run`, {}, { headers }));
export const reconnectRobot = (headers, id) => data(axios.post(`${base}/accounts/${id}/reconnect`, {}, { headers }));
export const closeAllRobotTrades = (headers, id) => data(axios.post(`${base}/accounts/${id}/close-all`, {}, { headers }));
export const removeRobotAccount = (headers, id, force) => data(axios.delete(`${base}/accounts/${id}${force ? "?force=1" : ""}`, { headers }));
export const fetchRobotTrades = (headers, id) => data(axios.get(`${base}/accounts/${id}/trades`, { headers }));
export const fetchRobotEvents = (headers, id) => data(axios.get(`${base}/accounts/${id}/events`, { headers }));

export const fetchRobotEaSetup = (headers, id) => data(axios.get(`${base}/accounts/${id}/ea`, { headers }));
export const rotateRobotEaToken = (headers, id) => data(axios.post(`${base}/accounts/${id}/ea/rotate`, {}, { headers }));

export const errorText = (err) => err?.response?.data?.message || err?.message || "Something went wrong";
