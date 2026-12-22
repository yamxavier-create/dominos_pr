import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { socket, setSocketAuth } from '../socket'
import { useGameStore } from '../store/gameStore'
import { useRoomStore, loadReconnectToken, loadResumableRoom, rememberActiveRoom } from '../store/roomStore'
import { leaveRoomLocally } from '../store/leaveRoom'
import { useAuthStore } from '../store/authStore'
import { useUIStore, ChatMessage, ActiveReaction } from '../store/uiStore'
import { useCallStore } from '../store/callStore'
import { useSocialStore, PresenceStatus } from '../store/socialStore'
import { signalHandlerRef, peerJoinedCallRef, peerLeftCallRef } from './useWebRTC'
import { playSfx, preloadSfx, stopSfx } from '../audio/sfx'
import { ClientGameState, RoundEndPayload, GameEndPayload, PassPayload, RematchVoteUpdate, RematchCancelled, BoneyardDrawPayload } from '../types/game'

export function useSocket() {
  const navigate = useNavigate()
  const { setGameState, setRoundEnd, setGameEnd, setLastTileSequence, addToScoreHistory, clearScoreHistory } = useGameStore()
  const { setError, setRoomCode, setPlayerName, setReconnectToken } = useRoomStore()
  const { addPasoNotification, setShowRoundEnd, setShowGameEnd, setSelectedTile, setRematchVotes, setRematchCancelled, clearRematchState } = useUIStore()

  useEffect(() => {
    if (!socket.connected) socket.connect()

    // Re-join room after socket reconnection (new socket ID needs to be registered)
    // The server matches the seat by userId or reconnect token, never by name.
    // Right after launch the room comes from storage: the app was closed or reloaded mid-game.
    let resumeCode = loadResumableRoom()
    const rejoin = () => {
      const { roomCode: current, reconnectToken } = useRoomStore.getState()
      const roomCode = current || resumeCode
      if (roomCode) {
        socket.emit('room:rejoin', { roomCode, reconnectToken: reconnectToken || loadReconnectToken(roomCode) })
      }
    }

    socket.on('connect', rejoin)

    // Recover from background: phone calls, app switches, screen lock can suspend
    // the WebSocket. When the page becomes visible (or network comes back), force
    // a reconnect if disconnected and re-emit room:rejoin to resync state.
    const ensureConnected = () => {
      if (!socket.connected) {
        socket.connect()
      } else {
        rejoin()
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') ensureConnected()
      // Leaving the app (or locking the phone) mid-game: remember the seat as of now
      const { roomCode } = useRoomStore.getState()
      if (document.visibilityState === 'hidden' && roomCode) rememberActiveRoom(roomCode)
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', ensureConnected)
    window.addEventListener('online', ensureConnected)

    socket.on('room:created', ({ roomCode, room, myPlayerIndex, reconnectToken }: {
      roomCode: string; room: any; myPlayerIndex: number; reconnectToken?: string
    }) => {
      useRoomStore.setState({ room, myPlayerIndex })
      setRoomCode(roomCode)
      if (reconnectToken) setReconnectToken(roomCode, reconnectToken)
      const myName = room?.players?.[myPlayerIndex]?.name
      if (myName) setPlayerName(myName)
      navigate('/lobby')
    })

    socket.on('room:joined', ({ roomCode, room, myPlayerIndex, reconnectToken }: {
      roomCode: string; room: any; myPlayerIndex: number; reconnectToken?: string
    }) => {
      resumeCode = undefined
      useRoomStore.setState({ room, myPlayerIndex })
      setRoomCode(roomCode)
      if (reconnectToken) setReconnectToken(roomCode, reconnectToken)
      // Back in a seat the room still lists in the call, but this page has no
      // camera running (reload, another device): tell the others we're out
      const mySeat = room?.players?.find((p: { index: number }) => p.index === myPlayerIndex)
      const { localStream, myAudioEnabled, myVideoEnabled } = useCallStore.getState()
      if (mySeat?.call && !localStream) {
        socket.emit('webrtc:lobby_opt', { roomCode, audio: false, video: false })
      } else if (!mySeat?.call && localStream) {
        // The other way around: a bot held the seat while we were gone, which took
        // it out of the call, but the camera here never stopped. Join again
        socket.emit('webrtc:lobby_opt', { roomCode, audio: myAudioEnabled, video: myVideoEnabled })
      }
      const myName = room?.players?.[myPlayerIndex]?.name
      if (myName) setPlayerName(myName)
      // Don't yank an in-progress game back to /lobby when we re-join after a
      // disconnect — the server will also send game:state_snapshot to resync.
      // Coming back to a game from anywhere else (the app was reopened) goes straight to the table.
      if (room?.status === 'in_game') {
        if (window.location.pathname !== '/game') navigate('/game')
      } else if (window.location.pathname !== '/game') {
        navigate('/lobby')
      }
    })

    socket.on('room:updated', ({ room, myPlayerIndex }: { room: any; myPlayerIndex?: number }) => {
      // Lobby seats get reindexed when someone leaves; the server sends each player their new seat.
      // Room and seat change together: the call rebuilds from both.
      const before = useRoomStore.getState().room
      if (before && before.roomCode === room.roomCode && room.status === 'waiting') {
        const diff = room.players.length - before.players.length
        if (diff > 0) playSfx('entra')
        else if (diff < 0) playSfx('sale')
      }
      useRoomStore.setState(typeof myPlayerIndex === 'number' ? { room, myPlayerIndex } : { room })
    })

    // The host closed the finished game: everyone is back in the room, call still up
    socket.on('room:back_to_lobby', () => {
      useGameStore.getState().resetGame()
      const ui = useUIStore.getState()
      ui.clearRematchState()
      ui.setShowRoundEnd(false)
      ui.setShowGameEnd(false)
      ui.setChatOpen(false)
      navigate('/lobby')
    })

    // The server won't give this device the seat back: stop rejoining and go home
    const kickedOut = (message: string) => () => {
      // A seat remembered from before the app was reopened is simply gone: no error for that
      if (resumeCode && !useRoomStore.getState().roomCode) {
        resumeCode = undefined
        leaveRoomLocally()
        return
      }
      leaveRoomLocally()
      setError(message)
      if (window.location.pathname === '/lobby' || window.location.pathname === '/game') navigate('/')
    }
    socket.on('room:rejoin_failed', kickedOut('Ya no tienes asiento en esa sala'))
    socket.on('room:session_replaced', kickedOut('Abriste esta sala en otro dispositivo'))
    socket.on('room:closed', kickedOut('La sala se cerró por inactividad'))

    // The server revoked or expired this session and cut the socket: drop the
    // token and come back as a guest (a seat in a room is kept via its reconnect token)
    socket.on('auth:session_ended', () => {
      useAuthStore.getState().logout()
      setSocketAuth(null)
      // A server-side disconnect never auto-reconnects in socket.io
      socket.once('disconnect', () => socket.connect())
    })

    socket.on('room:seat_swapped', ({ room, myPlayerIndex }: { room: any; myPlayerIndex: number }) => {
      useRoomStore.setState({ room, myPlayerIndex })
    })

    socket.on('room:error', ({ message }: { message: string }) => {
      setError(message)
    })

    socket.on('game:started', ({ gameState }: { gameState: ClientGameState }) => {
      setGameState(gameState)
      // Clear any stale end-of-game state (handles both initial start and next-game)
      setShowGameEnd(false)
      setShowRoundEnd(false)
      setSelectedTile(null)
      useGameStore.getState().clearGameEnd()
      useGameStore.getState().clearRoundEnd()
      clearScoreHistory()
      clearRematchState()
      useUIStore.getState().clearChatState()
      navigate('/game')
      preloadSfx()
      playSfx('start')
      if (gameState.isMyTurn) playSfx('turno', 900)
    })

    socket.on('game:state_snapshot', ({
      gameState,
      lastAction,
    }: { gameState: ClientGameState; lastAction: any }) => {
      const prev = useGameStore.getState().gameState
      const prevIsMyTurn = prev?.isMyTurn ?? false
      setGameState(gameState)
      if (gameState.phase === 'playing' && gameState.isMyTurn && !prevIsMyTurn) playSfx('turno', 350)
      if (!gameState.isMyTurn) stopSfx('tick')
      // Dismiss round-end modal when new hand starts (non-host players)
      if (gameState.phase === 'playing') {
        setShowRoundEnd(false)
        useGameStore.getState().clearRoundEnd()
      }
      // New game started — dismiss game-end modal and reset history
      if (gameState.phase === 'playing' && gameState.handNumber === 1) {
        setShowGameEnd(false)
        useGameStore.getState().clearGameEnd()
        clearScoreHistory()
      }
      // BUG-03: clear ghost tile selection when turn passes
      if (!gameState.isMyTurn) setSelectedTile(null)
      // BUG-01: use sequence to find newest tile, not array position (left-end plays land at index 0)
      if (lastAction?.type === 'play_tile' && gameState.board.tiles.length > 0) {
        playSfx('tileClack')
        const last = gameState.board.tiles.reduce((a, b) => a.sequence > b.sequence ? a : b)
        // Trigger tile fly animation from the player who placed it
        const action = lastAction as { playerIndex: number; tile?: { low: number; high: number }; targetEnd?: 'left' | 'right' }
        if (action.tile) {
          useUIStore.getState().setFlyingTile({
            playerIndex: action.playerIndex,
            tileId: last.tile.id,
            pip1: action.tile.low,
            pip2: action.tile.high,
            targetEnd: action.targetEnd ?? 'right',
          })
          // Clear flying tile after animation completes, then reveal board tile
          setTimeout(() => {
            useUIStore.getState().setFlyingTile(null)
            setLastTileSequence(last.sequence)
            setTimeout(() => setLastTileSequence(null), 500)
          }, 600)
        } else {
          setLastTileSequence(last.sequence)
          setTimeout(() => setLastTileSequence(null), 500)
        }
      }
    })

    socket.on('game:player_passed', (payload: PassPayload) => {
      addPasoNotification(payload)
      playSfx('paso')
      setTimeout(() => {
        useUIStore.getState().removePasoNotification(payload.playerIndex)
      }, 4500)
    })

    socket.on('game:boneyard_draw', (payload: BoneyardDrawPayload) => {
      useGameStore.getState().queueBoneyardDraw(payload)
    })

    socket.on('game:round_ended', (data: RoundEndPayload) => {
      setRoundEnd(data)
      const handNumber = useGameStore.getState().gameState?.handNumber ?? 0
      addToScoreHistory(data, handNumber)
      stopSfx('tick')
      // After the last tile lands (its fly animation takes 600 ms)
      playSfx(data.isCapicu || data.isChuchazo ? 'capicu' : data.reason === 'blocked' ? 'tranque' : 'ganaMano', 700)
      // Brief pause so the final tile placement is visible before the modal opens
      setTimeout(() => setShowRoundEnd(true), 1500)
    })

    socket.on('game:game_ended', (data: GameEndPayload) => {
      setGameEnd(data)
      // Same applause for both teams: everyone sees the same ending
      playSfx('ganaPartida', 1600)
      // After a last hand, its summary leads to the result (Ver resultado);
      // a game that ends without one shows the result on its own
      if (!useGameStore.getState().roundEndData) setTimeout(() => setShowGameEnd(true), 1500)
    })

    socket.on('game:rematch_vote_update', (data: RematchVoteUpdate) => {
      setRematchVotes(data.votes, data.playerNames)
    })

    socket.on('game:rematch_accepted', () => {
      // Server will emit game:started after 2s delay — no action needed here
    })

    socket.on('game:rematch_cancelled', (data: RematchCancelled) => {
      setRematchCancelled({ playerIndex: data.disconnectedPlayerIndex, playerName: data.disconnectedPlayerName })
      setTimeout(() => {
        useUIStore.getState().clearRematchState()
        navigate('/lobby')
      }, 2500)
    })

    socket.on('webrtc:lobby_updated', ({ from, audio, video }: { from: number; audio: boolean; video: boolean }) => {
      useCallStore.getState().setPeerLobbyOpt(from, audio, video)
      if (audio || video) peerJoinedCallRef.current?.(from)
    })

    // Route WebRTC signaling to the hook instance
    socket.on('webrtc:signal', (data: { from: number; desc?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }) => {
      signalHandlerRef.current?.(data)
    })

    // Update peer mute/camera state in callStore
    socket.on('webrtc:peer_toggle', ({ from, micMuted, cameraOff }: { from: number; micMuted: boolean; cameraOff: boolean }) => {
      useCallStore.getState().setPeerMuted(from, micMuted)
      useCallStore.getState().setPeerCameraOff(from, cameraOff)
    })

    // A seat's human left the call for good (bot took the seat or they abandoned)
    socket.on('webrtc:peer_left', ({ playerIndex }: { playerIndex: number }) => {
      peerLeftCallRef.current?.(playerIndex)
    })

    // WebRTC signaling errors from server — signal relay failed
    socket.on('webrtc:error', ({ reason, to }: { reason: string; to: number }) => {
      console.error(`[WebRTC] Server signal error: ${reason} (target peer ${to})`)
    })

    socket.on('chat:message', (msg: ChatMessage) => {
      useUIStore.getState().addChatMessage(msg)
      // Show reactions as animated emojis near avatar
      if (msg.type === 'reaction') {
        const reaction: ActiveReaction = {
          id: msg.id,
          playerIndex: msg.playerIndex,
          emoji: msg.content,
        }
        useUIStore.getState().addActiveReaction(reaction)
        setTimeout(() => {
          useUIStore.getState().removeActiveReaction(reaction.id)
        }, 2500)
      }
    })

    socket.on('chat:history', ({ messages }: { messages: ChatMessage[] }) => {
      useUIStore.getState().setChatMessages(messages)
    })

    // Seat changes are news for the others; your own drop already shows the reconnect banner
    const isMe = (playerIndex: number) => playerIndex === useGameStore.getState().gameState?.myPlayerIndex

    socket.on('connection:player_disconnected', ({ playerIndex, playerName, graceMs }: { playerIndex: number; playerName: string; graceMs?: number }) => {
      if (isMe(playerIndex)) return
      useUIStore.getState().addSeatNotice({ playerName, kind: 'away', graceMs })
      playSfx('sale')
    })

    socket.on('connection:player_replaced', ({ playerIndex, playerName, reason }: { playerIndex: number; playerName: string; reason?: 'left' | 'timeout' }) => {
      if (isMe(playerIndex)) return
      useUIStore.getState().addSeatNotice({ playerName, kind: reason === 'left' ? 'left' : 'bot' })
      // A drop already sounded when it happened; leaving on purpose hasn't
      if (reason === 'left') playSfx('sale')
    })

    socket.on('connection:player_reconnected', ({ playerIndex, playerName }: { playerIndex: number; playerName: string }) => {
      if (isMe(playerIndex)) return
      useUIStore.getState().addSeatNotice({ playerName, kind: 'back' })
      playSfx('entra')
    })

    // Social events -- real-time friend updates
    socket.on('social:friend_request_received', (data: { requestId: string; from: { id: string; username: string; displayName: string; avatarUrl: string | null } }) => {
      useSocialStore.getState().addRequest({ requestId: data.requestId, user: { ...data.from, status: 'online' }, direction: 'incoming' })
    })

    socket.on('social:friend_request_sent', (data: { requestId: string; to: { id: string; username: string; displayName: string; avatarUrl: string | null } }) => {
      useSocialStore.getState().addRequest({ requestId: data.requestId, user: { ...data.to, status: 'online' }, direction: 'outgoing' })
    })

    socket.on('social:friend_accepted', (data: { friendshipId: string; friend: { id: string; username: string; displayName: string; avatarUrl: string | null } }) => {
      useSocialStore.getState().addFriend({ ...data.friend, status: 'online' })
      // Remove the request that was accepted (could be incoming or outgoing)
      const requests = useSocialStore.getState().requests
      const matchingReq = requests.find(r => r.user.id === data.friend.id)
      if (matchingReq) {
        useSocialStore.getState().removeRequest(matchingReq.requestId)
      }
    })

    socket.on('social:friend_rejected', (data: { requestId: string }) => {
      useSocialStore.getState().removeRequest(data.requestId)
    })

    socket.on('social:friend_removed', (data: { userId: string }) => {
      useSocialStore.getState().removeFriend(data.userId)
    })

    socket.on('social:game_invite', (data: { roomCode: string; from: { id: string; displayName: string }; playerCount: number; gameMode: string }) => {
      useSocialStore.getState().setGameInvite({
        ...data,
        timestamp: Date.now(),
      })
    })

    // Presence events -- real-time status updates
    socket.on('presence:friend_status_changed', (data: { userId: string; status: PresenceStatus; canJoin?: boolean }) => {
      useSocialStore.getState().updateFriendStatus(data.userId, data.status, data.canJoin)
    })

    socket.on('presence:friend_online', (data: { userId: string; displayName: string }) => {
      useSocialStore.getState().addPresenceNotification({
        id: `online-${data.userId}-${Date.now()}`,
        userId: data.userId,
        displayName: data.displayName,
        type: 'online',
        timestamp: Date.now(),
      })
    })

    socket.on('presence:friend_in_lobby', (data: { userId: string; displayName: string }) => {
      useSocialStore.getState().addPresenceNotification({
        id: `lobby-${data.userId}-${Date.now()}`,
        userId: data.userId,
        displayName: data.displayName,
        type: 'in_lobby',
        timestamp: Date.now(),
      })
    })

    socket.on('social:error', (data: { message: string }) => {
      console.warn('[Social] Error:', data.message)
    })

    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', ensureConnected)
      window.removeEventListener('online', ensureConnected)
      socket.off('connect')
      socket.off('room:created')
      socket.off('room:joined')
      socket.off('room:updated')
      socket.off('room:rejoin_failed')
      socket.off('room:session_replaced')
      socket.off('room:closed')
      socket.off('auth:session_ended')
      socket.off('room:seat_swapped')
      socket.off('room:back_to_lobby')
      socket.off('room:error')
      socket.off('game:started')
      socket.off('game:state_snapshot')
      socket.off('game:player_passed')
      socket.off('game:boneyard_draw')
      socket.off('game:round_ended')
      socket.off('game:game_ended')
      socket.off('game:rematch_vote_update')
      socket.off('game:rematch_accepted')
      socket.off('game:rematch_cancelled')
      socket.off('webrtc:lobby_updated')
      socket.off('webrtc:signal')
      socket.off('webrtc:peer_toggle')
      socket.off('webrtc:error')
      socket.off('webrtc:peer_left')
      socket.off('chat:message')
      socket.off('chat:history')
      socket.off('connection:player_disconnected')
      socket.off('connection:player_replaced')
      socket.off('connection:player_reconnected')
      socket.off('social:friend_request_received')
      socket.off('social:friend_request_sent')
      socket.off('social:friend_accepted')
      socket.off('social:friend_rejected')
      socket.off('social:friend_removed')
      socket.off('social:game_invite')
      socket.off('presence:friend_status_changed')
      socket.off('presence:friend_online')
      socket.off('presence:friend_in_lobby')
      socket.off('social:error')
    }
  }, [])
}
