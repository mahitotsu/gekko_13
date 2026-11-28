package jp.gekko13.auth;

import org.springframework.stereotype.Component;

/** secure の版。防御を外すエンドポイントを持たない。 */
@Component
class SecureDefenses implements Defenses {

	@Override
	public boolean enabled(String id) {
		return true;
	}

}
