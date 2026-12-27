import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    /// Belongs to the app, not to the window: a ride goes on while the window is closed or in the background.
    let core = Core()

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        core.start()
        return true
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var core: Core { (UIApplication.shared.delegate as! AppDelegate).core }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = WebViewController(core: core)
        window.makeKeyAndVisible()
        self.window = window
    }

    func sceneWillEnterForeground(_ scene: UIScene) { core.uiVisible = true }
    func sceneDidBecomeActive(_ scene: UIScene) { core.overlay.dismiss() }
    func sceneDidEnterBackground(_ scene: UIScene) { core.uiVisible = false }
}
