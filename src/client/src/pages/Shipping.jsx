import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ShippingPage from '../../../shared/Shipping';

export default function Shipping() {
  const navigate = useNavigate();
  const [user, setUser] = useState(localStorage.getItem('actingUserId'));
  useEffect(() => {
    const sync = () => setUser(localStorage.getItem('actingUserId'));
    sync();
    window.addEventListener('acting-user-change', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('acting-user-change', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return user ? (
    <ShippingPage key={user} owner={user} back={() => navigate(window.history.state?.idx ? -1 : '/won')} />
  ) : (
    <div>正在获取当前账号…</div>
  );
}
