import type { ServiceCatalog, SuiteOnboarding } from '@halfdesk/types';
import type { ServiceContext } from '../context';

/** M11: the services' and the setup chat's state live in `@halfdesk/suite` (`halfdesk dev` shares them). */
export { profileAnswers, serviceOf, serviceStates, setupState, type ServiceState, type SetupProgress } from '@halfdesk/suite';

/** The command-line tools the suite's services take (`cli: official`), by command. */
export function cliCommands(onboarding: SuiteOnboarding | undefined, catalog: ServiceCatalog): string[] {
  return (onboarding?.services ?? []).flatMap((service) => {
    const command = service.cli ? catalog.services.find((entry) => entry.id === service.id)?.cli?.command : undefined;
    return command ? [command] : [];
  });
}

/** `serviceStates`' CLI check: the suite's tools checked when they weren't lately, then whether each is signed in. */
export async function cliSignedIn(context: Pick<ServiceContext, 'clis'>, onboarding: SuiteOnboarding | undefined, catalog: ServiceCatalog): Promise<(command: string) => boolean> {
  const clis = context.clis;
  if (!clis) return () => false;
  await clis.ensure(cliCommands(onboarding, catalog));
  return (command) => clis.signedIn(command);
}
