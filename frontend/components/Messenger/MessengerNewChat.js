import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, X } from 'lucide-react';
import { axios } from '@/library/_axios';
import Avatar from '@/components/common/Avatar';
import MessengerComposer from './MessengerComposer';
import { showToast } from '@/components/Layout/Toast';
import {
  buildSendMessage, chatRequestId, chatUserId, isChatReady, sendAndConfirmMessage, uploadMessageFiles,
} from '@/library/messengerCompose';
import { useUpdateBlocker } from '@/library/updateSafety';

export default function MessengerNewChat({ wsRef, onBack, onOpenRoom }) {
  const { t } = useTranslation();
  const [users, setUsers] = useState([]);
  const [selected, setSelected] = useState([]);
  const [search, setSearch] = useState('');
  const [sending, setSending] = useState(false);
  const formRef = useRef(null);
  const room = useRef(null);
  const [myUserId] = useState(chatUserId);
  useUpdateBlocker('draft', selected.length > 0 || !!search);

  useEffect(() => {
    const fetchUsers = async () => {
      try {
        const res = await axios.get('/chat/users');
        if (res.data.status) {
          setUsers(res.data.users.filter((u) => u.user_id !== myUserId));
        }
      } catch {}
    };
    fetchUsers();
  }, []);

  const toggleUser = (user) => {
    room.current = null;
    setSelected((prev) => {
      const exists = prev.find((u) => u.user_id === user.user_id);
      if (exists) return prev.filter((u) => u.user_id !== user.user_id);
      return [...prev, user];
    });
    setSearch('');
  };

  const removeUser = (userId) => {
    room.current = null;
    setSelected((prev) => prev.filter((u) => u.user_id !== userId));
  };

  const filteredUsers = users.filter((u) => {
    if (selected.find((s) => s.user_id === u.user_id)) return false;
    if (!search) return true;
    // /chat/users 응답에는 email이 없다(보안 수정 47b332b) — 이름으로만 찾는다.
    return u.username.toLowerCase().includes(search.toLowerCase());
  });

  // composer 전송: 방 생성 → 원본 첨부 업로드 → 첫 메시지 전송 → 방 오픈
  const handleComposerSubmit = async (payload, attempt) => {
    if (selected.length === 0 || !formRef.current) return false;
    const ready = () => !!formRef.current && isChatReady(wsRef.current, myUserId);
    if (!ready()) {
      showToast(t('messenger.chatRoom.notConnected'), 'error');
      return false;
    }
    setSending(true);
    try {
      // POST 응답 자체를 잃어도 같은 대상에게 재시도하면 처음 만든 방을 돌려받는다.
      room.current ??= { clientId: chatRequestId(), uploads: new WeakMap() };
      const target = room.current;
      if (!target.roomId) {
        const isDm = selected.length === 1;
        const res = await axios.post('/chat', {
          client_room_id: target.clientId,
          room_type: isDm ? 'dm' : 'group',
          room_name: isDm ? null : selected.map((u) => u.username).join(', '),
          member_ids: selected.map((u) => u.user_id),
        });
        if (!res.data.status || !res.data.room_id) {
          showToast(t('messenger.newChat.createRoomFailed'), 'error');
          return false;
        }
        target.roomId = res.data.room_id;
      }
      const uploaded = await uploadMessageFiles(target.roomId, payload.attachments, target.uploads, ready);
      if (!formRef.current) return false;
      if (!ready() || !uploaded) {
        showToast(t(!ready() ? 'messenger.chatRoom.notConnected' : 'messenger.composer.uploadFailed'), 'error');
        return false;
      }
      const message = buildSendMessage(target.roomId, payload, uploaded);
      const confirmed = await sendAndConfirmMessage(wsRef.current, myUserId, message, attempt);
      if (!confirmed && formRef.current) showToast(t('messenger.chatRoom.unconfirmed'), 'warning');
      return confirmed;
    } catch {
      showToast(t('messenger.newChat.sendFailed'), 'error');
      return false;
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="MessengerNewChat" ref={formRef}>
      <div className="MessengerNewChat__Header">
        <button className="MessengerNewChat__BackBtn" onClick={onBack}>
          <ArrowLeft size={16} />
        </button>
        <span className="MessengerNewChat__Title">{t('messenger.chatList.newChat')}</span>
      </div>

      <div className="MessengerNewChat__To">
        <span className="MessengerNewChat__ToLabel">{t('messenger.newChat.toLabel')}</span>
        <div className="MessengerNewChat__ToField">
          {selected.map((user) => (
            <span key={user.user_id} className="MessengerNewChat__Chip">
              {user.username}
              <button
                className="MessengerNewChat__ChipRemove"
                disabled={sending}
                onClick={() => removeUser(user.user_id)}
              >
                <X size={12} />
              </button>
            </span>
          ))}
          <input
            type="text"
            disabled={sending}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={selected.length === 0 ? t('messenger.userList.searchPlaceholder') : ''}
            className="MessengerNewChat__SearchInput"
          />
        </div>
      </div>

      <div className="MessengerNewChat__UserList">
        {filteredUsers.map((user) => (
          <button
            key={user.user_id}
            className="MessengerNewChat__UserItem"
            disabled={sending}
            onClick={() => toggleUser(user)}
          >
            <Avatar user={user} size={28} className="MessengerNewChat__Avatar" />
            <div className="MessengerNewChat__UserInfo">
              <span className="MessengerNewChat__UserName">{user.username}</span>
            </div>
          </button>
        ))}
      </div>

      <MessengerComposer
        roomId={null}
        members={selected}
        disabled={selected.length === 0}
        selfDrop
        onSubmit={handleComposerSubmit}
        onConfirmed={onOpenRoom}
      />
    </div>
  );
}
