import { SceneShell } from "../components/shell/SceneShell";
import { IMAGE_ASSET_PATHS } from "../game/assetPaths";
interface LobbyButtonImages { quickMatch: string; vsCpu: string; createRoom: string; joinRoom: string }
interface LobbyScreenProps {
  backgroundImage?: string;
  buttonImages: LobbyButtonImages;
  onQuickMatch: () => void;
  onVsCpu: () => void;
  onCreateRoom: () => void;
  onJoinRoom: () => void;
}
export function LobbyScreen({ backgroundImage, buttonImages, onQuickMatch, onVsCpu, onCreateRoom, onJoinRoom }: LobbyScreenProps) {
  return (
    <SceneShell backgroundImage={backgroundImage}>
      <SceneShell.Panel className="lobby-panel">
        <h1 className="lobby-title"><img src={IMAGE_ASSET_PATHS.lobby.titleModeSelect} alt="모드 선택" draggable={false} /></h1>
        <nav className="lobby-menu" aria-label="대전 모드">
          <SceneShell.ImageButton imageSrc={buttonImages.quickMatch} label="빠른 대전" onClick={onQuickMatch} />
          <SceneShell.ImageButton imageSrc={buttonImages.vsCpu} label="VS CPU" onClick={onVsCpu} />
          <SceneShell.ImageButton imageSrc={buttonImages.createRoom} label="방 만들기" onClick={onCreateRoom} />
          <SceneShell.ImageButton imageSrc={buttonImages.joinRoom} label="참가하기" onClick={onJoinRoom} />
        </nav>
      </SceneShell.Panel>
    </SceneShell>
  );
}
