import { SceneShell } from "../components/shell/SceneShell";
import { IMAGE_ASSET_PATHS } from "../game/assetPaths";
interface StartScreenProps { backgroundImage?: string; startButtonImage: string; onStart: () => void }
export function StartScreen({ backgroundImage, startButtonImage, onStart }: StartScreenProps) {
  return (
    <SceneShell backgroundImage={backgroundImage}>
      <SceneShell.Panel className="start-panel">
        <h1 className="start-title"><img src={IMAGE_ASSET_PATHS.start.title} alt="드래곤볼 쎄쎄쎄" draggable={false} /></h1>
        <SceneShell.ImageButton imageSrc={startButtonImage} label="게임 시작" onClick={onStart} className="start-button" />
      </SceneShell.Panel>
    </SceneShell>
  );
}
